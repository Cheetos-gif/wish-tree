import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  CfnOutput,
  Duration,
  RemovalPolicy,
  Stack,
  type StackProps,
  aws_amplify as amplify,
  aws_apigateway as apigw,
  aws_budgets as budgets,
  aws_cloudfront as cloudfront,
  aws_cloudfront_origins as origins,
  aws_cognito as cognito,
  aws_dynamodb as dynamodb,
  aws_iam as iam,
  aws_lambda as lambda,
  aws_lambda_event_sources as eventSources,
  aws_lambda_nodejs as nodejs,
  aws_s3 as s3,
  aws_ses as ses,
} from 'aws-cdk-lib';
import type { Construct } from 'constructs';

const HANDLERS_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../backend/src/handlers',
);

export interface WishTreeStackProps extends StackProps {
  sesSenderEmail: string;
  budgetAlertEmail: string;
  frontendOrigin: string;
  bedrockModelId: string;
  bedrockRegion: string;
}

export class WishTreeStack extends Stack {
  constructor(scope: Construct, id: string, props: WishTreeStackProps) {
    super(scope, id, props);

    // ---------- Auth: Cognito user pool + groups ----------
    const userPool = new cognito.UserPool(this, 'UserPool', {
      userPoolName: 'wish-tree-users',
      selfSignUpEnabled: true,
      signInAliases: { email: true },
      autoVerify: { email: true },
      removalPolicy: RemovalPolicy.DESTROY, // hackathon: DESTROY for easy teardown
    });
    const userPoolClient = userPool.addClient('WebClient', { generateSecret: false });
    new cognito.CfnUserPoolGroup(this, 'NgoGroup', {
      userPoolId: userPool.userPoolId,
      groupName: 'ngo',
    });
    new cognito.CfnUserPoolGroup(this, 'DonorGroup', {
      userPoolId: userPool.userPoolId,
      groupName: 'donor',
    });

    // ---------- Data: DynamoDB ----------
    const tableDefaults = {
      billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
      removalPolicy: RemovalPolicy.DESTROY,
    };
    const wishesTable = new dynamodb.Table(this, 'WishesTable', {
      tableName: 'Wishes',
      partitionKey: { name: 'wishId', type: dynamodb.AttributeType.STRING },
      ...tableDefaults,
    });
    wishesTable.addGlobalSecondaryIndex({
      indexName: 'status-city-index',
      partitionKey: { name: 'status', type: dynamodb.AttributeType.STRING },
      sortKey: { name: 'city', type: dynamodb.AttributeType.STRING },
    });
    const ngosTable = new dynamodb.Table(this, 'NgosTable', {
      tableName: 'NGOs',
      partitionKey: { name: 'ngoId', type: dynamodb.AttributeType.STRING },
      ...tableDefaults,
    });
    const donorsTable = new dynamodb.Table(this, 'DonorsTable', {
      tableName: 'Donors',
      partitionKey: { name: 'donorId', type: dynamodb.AttributeType.STRING },
      ...tableDefaults,
    });

    // ---------- Storage: private letters bucket ----------
    const lettersBucket = new s3.Bucket(this, 'LettersBucket', {
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      encryption: s3.BucketEncryption.S3_MANAGED,
      enforceSSL: true,
      cors: [
        {
          allowedMethods: [s3.HttpMethods.PUT],
          allowedOrigins: [props.frontendOrigin],
          allowedHeaders: ['*'],
        },
      ],
      removalPolicy: RemovalPolicy.RETAIN, // originals contain kids' data: never auto-delete
    });

    // ---------- Storage: redacted images, served only via CloudFront ----------
    const redactedBucket = new s3.Bucket(this, 'RedactedBucket', {
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL, // CloudFront OAC reads it; no direct public access
      encryption: s3.BucketEncryption.S3_MANAGED,
      enforceSSL: true,
      removalPolicy: RemovalPolicy.DESTROY,
      autoDeleteObjects: true,
    });
    const distribution = new cloudfront.Distribution(this, 'RedactedCdn', {
      defaultBehavior: {
        origin: origins.S3BucketOrigin.withOriginAccessControl(redactedBucket),
        viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
      },
    });

    // ---------- Email: SES ----------
    new ses.EmailIdentity(this, 'SenderIdentity', {
      identity: ses.Identity.email(props.sesSenderEmail),
    });

    // ---------- Lambdas ----------
    const commonEnv = {
      WISHES_TABLE: wishesTable.tableName,
      NGOS_TABLE: ngosTable.tableName,
      DONORS_TABLE: donorsTable.tableName,
      LETTERS_BUCKET: lettersBucket.bucketName,
      REDACTED_BUCKET: redactedBucket.bucketName,
      CDN_URL: `https://${distribution.distributionDomainName}`,
      SES_SENDER_EMAIL: props.sesSenderEmail,
    };
    const fn = (name: string, file: string, extra: Partial<nodejs.NodejsFunctionProps> = {}) =>
      new nodejs.NodejsFunction(this, name, {
        entry: path.join(HANDLERS_DIR, `${file}.ts`),
        handler: 'handler',
        runtime: lambda.Runtime.NODEJS_22_X,
        timeout: Duration.seconds(15),
        memorySize: 256,
        environment: commonEnv,
        ...extra,
      });

    const healthFn = fn('HealthFn', 'health');
    const uploadUrlFn = fn('UploadUrlFn', 'uploadUrl');
    const listWishesFn = fn('ListWishesFn', 'listWishes');
    const getWishFn = fn('GetWishFn', 'getWish');
    const claimWishFn = fn('ClaimWishFn', 'claimWish');
    const reviewWishFn = fn('ReviewWishFn', 'reviewWish');
    const approveWishFn = fn('ApproveWishFn', 'approveWish');
    const updateStatusFn = fn('UpdateStatusFn', 'updateStatus');
    const pipelineFn = fn('PipelineFn', 'pipeline', {
      timeout: Duration.minutes(2),
      memorySize: 512,
      environment: {
        ...commonEnv,
        BEDROCK_MODEL_ID: props.bedrockModelId,
        BEDROCK_REGION: props.bedrockRegion,
      },
    });

    // Permissions (broad-but-scoped; tighten per handler when implementing)
    lettersBucket.grantPut(uploadUrlFn);
    wishesTable.grantReadData(listWishesFn);
    wishesTable.grantReadData(getWishFn);
    wishesTable.grantReadWriteData(claimWishFn);
    donorsTable.grantReadData(claimWishFn);
    ngosTable.grantReadData(claimWishFn);
    wishesTable.grantReadWriteData(reviewWishFn);
    wishesTable.grantReadWriteData(approveWishFn);
    wishesTable.grantReadWriteData(updateStatusFn);
    donorsTable.grantReadData(updateStatusFn);
    lettersBucket.grantReadWrite(updateStatusFn); // thank-you note upload (TODO: decide bucket)
    updateStatusFn.addToRolePolicy(
      new iam.PolicyStatement({ actions: ['ses:SendEmail', 'ses:SendRawEmail'], resources: ['*'] }),
    );
    lettersBucket.grantRead(pipelineFn);
    redactedBucket.grantWrite(pipelineFn);
    wishesTable.grantWriteData(pipelineFn);
    ngosTable.grantReadData(pipelineFn);
    pipelineFn.addToRolePolicy(
      new iam.PolicyStatement({
        actions: [
          'textract:DetectDocumentText',
          'textract:AnalyzeDocument',
          'rekognition:DetectFaces',
          'bedrock:InvokeModel',
        ],
        resources: ['*'],
      }),
    );

    // Pipeline trigger: new object in the private bucket's letters/ prefix
    pipelineFn.addEventSource(
      new eventSources.S3EventSource(lettersBucket, {
        events: [s3.EventType.OBJECT_CREATED],
        filters: [{ prefix: 'letters/' }],
      }),
    );

    // ---------- API Gateway (REST) ----------
    const api = new apigw.RestApi(this, 'Api', {
      restApiName: 'wish-tree-api',
      deployOptions: { stageName: 'prod' },
      defaultCorsPreflightOptions: {
        allowOrigins: [props.frontendOrigin],
        allowMethods: apigw.Cors.ALL_METHODS,
        allowHeaders: ['Content-Type', 'Authorization'],
      },
    });
    const authorizer = new apigw.CognitoUserPoolsAuthorizer(this, 'Authorizer', {
      cognitoUserPools: [userPool],
    });
    // Group membership (ngo / donor) is checked inside handlers via the cognito:groups claim. TODO
    const secured = {
      authorizer,
      authorizationType: apigw.AuthorizationType.COGNITO,
    };
    const int = (f: lambda.IFunction) => new apigw.LambdaIntegration(f);

    api.root.addResource('health').addMethod('GET', int(healthFn));
    api.root.addResource('upload-url').addMethod('POST', int(uploadUrlFn), secured);
    const wishes = api.root.addResource('wishes');
    wishes.addMethod('GET', int(listWishesFn)); // public
    const wish = wishes.addResource('{wishId}');
    wish.addMethod('GET', int(getWishFn)); // public
    wish.addResource('claim').addMethod('POST', int(claimWishFn), secured);
    wish.addResource('review').addMethod('PUT', int(reviewWishFn), secured);
    wish.addResource('approve').addMethod('POST', int(approveWishFn), secured);
    wish.addResource('status').addMethod('PATCH', int(updateStatusFn), secured);

    // ---------- Hosting: Amplify (connect the GitHub repo in the Amplify console) ----------
    const amplifyApp = new amplify.CfnApp(this, 'AmplifyApp', {
      name: 'wish-tree',
      platform: 'WEB',
      customRules: [
        // SPA fallback for React Router
        {
          source:
            '</^[^.]+$|\\.(?!(css|gif|ico|jpg|js|png|txt|svg|woff|woff2|ttf|map|json|webp)$)([^.]+$)/>',
          target: '/index.html',
          status: '200',
        },
      ],
      environmentVariables: [
        { name: 'VITE_AWS_REGION', value: this.region },
        { name: 'VITE_API_URL', value: api.url },
        { name: 'VITE_COGNITO_USER_POOL_ID', value: userPool.userPoolId },
        { name: 'VITE_COGNITO_CLIENT_ID', value: userPoolClient.userPoolClientId },
        { name: 'VITE_CDN_URL', value: `https://${distribution.distributionDomainName}` },
        { name: 'AMPLIFY_MONOREPO_APP_ROOT', value: 'frontend' },
      ],
    });
    new amplify.CfnBranch(this, 'AmplifyMainBranch', {
      appId: amplifyApp.attrAppId,
      branchName: 'main',
      enableAutoBuild: true,
    });

    // ---------- Cost guard: $10 monthly budget ----------
    new budgets.CfnBudget(this, 'MonthlyBudget', {
      budget: {
        budgetName: 'wish-tree-monthly-10usd',
        budgetType: 'COST',
        timeUnit: 'MONTHLY',
        budgetLimit: { amount: 10, unit: 'USD' },
      },
      notificationsWithSubscribers: [
        { threshold: 50, type: 'ACTUAL' },
        { threshold: 80, type: 'ACTUAL' },
        { threshold: 100, type: 'FORECASTED' },
      ].map((n) => ({
        notification: {
          notificationType: n.type,
          comparisonOperator: 'GREATER_THAN',
          threshold: n.threshold,
          thresholdType: 'PERCENTAGE',
        },
        subscribers: [{ subscriptionType: 'EMAIL', address: props.budgetAlertEmail }],
      })),
    });

    // ---------- Outputs (copy into .env as VITE_*) ----------
    new CfnOutput(this, 'ApiUrl', { value: api.url });
    new CfnOutput(this, 'UserPoolId', { value: userPool.userPoolId });
    new CfnOutput(this, 'UserPoolClientId', { value: userPoolClient.userPoolClientId });
    new CfnOutput(this, 'CdnUrl', { value: `https://${distribution.distributionDomainName}` });
    new CfnOutput(this, 'LettersBucketName', { value: lettersBucket.bucketName });
    new CfnOutput(this, 'AmplifyAppId', { value: amplifyApp.attrAppId });
  }
}
