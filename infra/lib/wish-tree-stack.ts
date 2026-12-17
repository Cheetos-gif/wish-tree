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
import { GoFunction } from '@aws-cdk/aws-lambda-go-alpha';
import type { Construct } from 'constructs';
import { buildApiDefinition } from './api-definition';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const BACKEND_DIR = path.join(ROOT_DIR, 'backend');
const HANDLERS_DIR = path.join(BACKEND_DIR, 'src/handlers');
const SPEC_PATH = path.join(ROOT_DIR, 'openapi/openapi.yaml');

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
    // API handlers: Go on provided.al2023 / arm64, one binary per backend/cmd/<operationId>.
    const goFn = (name: string, operationId: string) =>
      new GoFunction(this, name, {
        entry: path.join(BACKEND_DIR, 'cmd', operationId),
        moduleDir: BACKEND_DIR,
        runtime: lambda.Runtime.PROVIDED_AL2023,
        architecture: lambda.Architecture.ARM_64,
        timeout: Duration.seconds(15),
        memorySize: 256,
        environment: { ...commonEnv, FRONTEND_ORIGIN: props.frontendOrigin },
        bundling: { cgoEnabled: false, goBuildFlags: ['-trimpath', '-ldflags="-s -w"'] },
      });

    const healthFn = goFn('HealthFn', 'health');
    const uploadUrlFn = goFn('UploadUrlFn', 'uploadUrl');
    const listWishesFn = goFn('ListWishesFn', 'listWishes');
    const getWishFn = goFn('GetWishFn', 'getWish');
    const claimWishFn = goFn('ClaimWishFn', 'claimWish');
    const reviewWishFn = goFn('ReviewWishFn', 'reviewWish');
    const approveWishFn = goFn('ApproveWishFn', 'approveWish');
    const updateStatusFn = goFn('UpdateStatusFn', 'updateStatus');

    // AI pipeline stays on Node.js (separate scope).
    const pipelineFn = new nodejs.NodejsFunction(this, 'PipelineFn', {
      entry: path.join(HANDLERS_DIR, 'pipeline.ts'),
      handler: 'handler',
      runtime: lambda.Runtime.NODEJS_22_X,
      timeout: Duration.minutes(2),
      memorySize: 512,
      environment: {
        ...commonEnv,
        BEDROCK_MODEL_ID: props.bedrockModelId,
        BEDROCK_REGION: props.bedrockRegion,
      },
    });

    // Permissions: each handler gets only what it uses.
    const sendEmail = new iam.PolicyStatement({
      actions: ['ses:SendEmail', 'ses:SendRawEmail'],
      resources: ['*'],
    });
    lettersBucket.grantPut(uploadUrlFn, 'letters/*');
    wishesTable.grantReadData(listWishesFn);
    wishesTable.grantReadData(getWishFn);
    wishesTable.grantReadWriteData(claimWishFn);
    donorsTable.grantReadWriteData(claimWishFn); // donor profile is created on first claim
    ngosTable.grantReadData(claimWishFn);
    claimWishFn.addToRolePolicy(sendEmail); // drop-off address email
    wishesTable.grantReadWriteData(reviewWishFn);
    wishesTable.grantReadWriteData(approveWishFn);
    wishesTable.grantReadWriteData(updateStatusFn);
    donorsTable.grantReadData(updateStatusFn);
    redactedBucket.grantRead(updateStatusFn, 'thank-you/*'); // checks the redacted note exists
    updateStatusFn.addToRolePolicy(sendEmail); // thank-you email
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

    // ---------- API Gateway (REST), defined by openapi/openapi.yaml ----------
    const apiFunctions: Record<string, lambda.IFunction> = {
      health: healthFn,
      uploadUrl: uploadUrlFn,
      listWishes: listWishesFn,
      getWish: getWishFn,
      claimWish: claimWishFn,
      reviewWish: reviewWishFn,
      approveWish: approveWishFn,
      updateStatus: updateStatusFn,
    };
    const api = new apigw.SpecRestApi(this, 'Api', {
      restApiName: 'wish-tree-api',
      deployOptions: { stageName: 'prod' },
      apiDefinition: apigw.ApiDefinition.fromInline(
        buildApiDefinition(this, {
          specPath: SPEC_PATH,
          functions: apiFunctions,
          userPoolArn: userPool.userPoolArn,
          allowOrigin: props.frontendOrigin,
        }),
      ),
    });
    // Group membership (ngo / donor) is enforced in the handlers from the cognito:groups claim.
    for (const [operationId, f] of Object.entries(apiFunctions)) {
      f.addPermission(`${operationId}ApiInvoke`, {
        principal: new iam.ServicePrincipal('apigateway.amazonaws.com'),
        sourceArn: api.arnForExecuteApi(),
      });
    }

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
