import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  CfnOutput,
  Duration,
  RemovalPolicy,
  Stack,
  type StackProps,
  Validations,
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
  aws_logs as logs,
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
  /**
   * SES sandbox only: verified demo recipient addresses. In the sandbox SES also checks the
   * sender's IAM permission against each recipient identity, so these are added to the
   * SendEmail policy. Leave empty once the account has SES production access.
   */
  sesSandboxRecipients?: string[];
  /** Optional reserved concurrency for the AI pipeline (needs account headroom, see README). */
  pipelineReservedConcurrency?: number;
}

/** API Gateway limits. Low on purpose: a hackathon demo on a $10 budget. */
export const API_THROTTLE = {
  stage: { rateLimit: 10, burstLimit: 20 },
  // Claims send email and write two tables; uploads start the paid AI pipeline.
  methods: {
    '/wishes/{wishId}/claim/POST': { rateLimit: 2, burstLimit: 5 },
    '/upload-url/POST': { rateLimit: 2, burstLimit: 5 },
  },
} as const;

/** Attributes the ngoId-status index copies: exactly what the NGO view (NgoWish) needs. */
const NGO_INDEX_ATTRIBUTES = [
  'city',
  'wishText',
  'childAge',
  'giftIdea',
  'giftPrice',
  'redactedImageUrl',
  'thankYouNoteUrl',
  'donorId',
  'createdAt',
  'updatedAt',
  'claimedAt',
  'giftReceivedAt',
  'deliveredAt',
];

export class WishTreeStack extends Stack {
  constructor(scope: Construct, id: string, props: WishTreeStackProps) {
    super(scope, id, props);

    // Lambda defaults: two-week logs, bounded timeouts.
    const logGroup = (name: string) =>
      new logs.LogGroup(this, `${name}Logs`, {
        retention: logs.RetentionDays.TWO_WEEKS,
        removalPolicy: RemovalPolicy.DESTROY,
      });

    // ---------- Auth: Cognito user pool + groups ----------
    const userPool = new cognito.UserPool(this, 'UserPool', {
      userPoolName: 'wish-tree-users',
      selfSignUpEnabled: true,
      signInAliases: { email: true },
      autoVerify: { email: true },
      accountRecovery: cognito.AccountRecovery.EMAIL_ONLY,
      // Optional app-based MFA (no SMS cost). NGO staff should turn it on.
      mfa: cognito.Mfa.OPTIONAL,
      mfaSecondFactor: { otp: true, sms: false },
      passwordPolicy: {
        minLength: 10,
        requireLowercase: true,
        requireUppercase: true,
        requireDigits: true,
        requireSymbols: true,
      },
      // The NGO a staff member works for. Only an admin can set it: the web client may read
      // it (it is in the ID token) but not write it, at sign-up or later.
      customAttributes: {
        ngoId: new cognito.StringAttribute({ minLen: 1, maxLen: 64, mutable: true }),
      },
      removalPolicy: RemovalPolicy.DESTROY, // hackathon: DESTROY for easy teardown
    });
    const userPoolClient = userPool.addClient('WebClient', {
      generateSecret: false,
      preventUserExistenceErrors: true,
      readAttributes: new cognito.ClientAttributes()
        .withStandardAttributes({ email: true, emailVerified: true, fullname: true })
        .withCustomAttributes('ngoId'),
      writeAttributes: new cognito.ClientAttributes().withStandardAttributes({
        email: true,
        fullname: true,
      }),
    });
    new cognito.CfnUserPoolGroup(this, 'NgoGroup', {
      userPoolId: userPool.userPoolId,
      groupName: 'ngo',
    });
    new cognito.CfnUserPoolGroup(this, 'DonorGroup', {
      userPoolId: userPool.userPoolId,
      groupName: 'donor',
    });

    // Post-confirmation trigger: every confirmed self sign-up joins the donor group.
    // No dependency cycle: the pool references the function, and the group permission is a
    // separate policy that references the pool, which the function does not depend on.
    const postConfirmationFn = new GoFunction(this, 'PostConfirmationFn', {
      entry: path.join(BACKEND_DIR, 'cmd', 'postConfirmation'),
      moduleDir: BACKEND_DIR,
      runtime: lambda.Runtime.PROVIDED_AL2023,
      architecture: lambda.Architecture.ARM_64,
      timeout: Duration.seconds(5), // Cognito waits at most 5 s for a trigger
      memorySize: 128,
      logGroup: logGroup('PostConfirmationFn'),
      bundling: { cgoEnabled: false, goBuildFlags: ['-trimpath', '-ldflags="-s -w"'] },
    });
    userPool.addTrigger(cognito.UserPoolOperation.POST_CONFIRMATION, postConfirmationFn);
    new iam.Policy(this, 'PostConfirmationAddToGroup', {
      roles: [postConfirmationFn.role!],
      statements: [
        new iam.PolicyStatement({
          actions: ['cognito-idp:AdminAddUserToGroup'],
          resources: [userPool.userPoolArn],
        }),
      ],
    });

    // ---------- Data: DynamoDB ----------
    const tableDefaults = {
      billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
      removalPolicy: RemovalPolicy.DESTROY,
      // Point-in-time recovery: undo a bad write or delete for up to 35 days.
      pointInTimeRecoverySpecification: { pointInTimeRecoveryEnabled: true },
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
    // An NGO's own wishes by status (review queue, dashboard). Copies only the NGO view's
    // fields, so private attributes and the original letter key stay out of the index.
    wishesTable.addGlobalSecondaryIndex({
      indexName: 'ngoId-status-index',
      partitionKey: { name: 'ngoId', type: dynamodb.AttributeType.STRING },
      sortKey: { name: 'status', type: dynamodb.AttributeType.STRING },
      projectionType: dynamodb.ProjectionType.INCLUDE,
      nonKeyAttributes: NGO_INDEX_ATTRIBUTES,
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

    // ---------- Storage: S3 server access logs (who read or wrote a letter) ----------
    const accessLogsBucket = new s3.Bucket(this, 'AccessLogsBucket', {
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      encryption: s3.BucketEncryption.S3_MANAGED,
      enforceSSL: true,
      minimumTLSVersion: 1.2,
      objectOwnership: s3.ObjectOwnership.BUCKET_OWNER_ENFORCED,
      lifecycleRules: [{ expiration: Duration.days(90) }],
      removalPolicy: RemovalPolicy.RETAIN, // audit trail for the letters bucket
    });

    // ---------- Storage: private letters bucket ----------
    const lettersBucket = new s3.Bucket(this, 'LettersBucket', {
      serverAccessLogsBucket: accessLogsBucket,
      serverAccessLogsPrefix: 'letters/',
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      encryption: s3.BucketEncryption.S3_MANAGED,
      enforceSSL: true,
      minimumTLSVersion: 1.2,
      objectOwnership: s3.ObjectOwnership.BUCKET_OWNER_ENFORCED,
      cors: [
        {
          // Browser uploads with the presigned URL. The signature covers Content-Type.
          allowedMethods: [s3.HttpMethods.PUT],
          allowedOrigins: [props.frontendOrigin],
          allowedHeaders: ['Content-Type'],
          maxAge: 600,
        },
      ],
      removalPolicy: RemovalPolicy.RETAIN, // originals contain kids' data: never auto-delete
    });

    // ---------- Storage: redacted images, served only via CloudFront ----------
    const redactedBucket = new s3.Bucket(this, 'RedactedBucket', {
      serverAccessLogsBucket: accessLogsBucket,
      serverAccessLogsPrefix: 'redacted/',
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL, // CloudFront OAC reads it; no direct public access
      encryption: s3.BucketEncryption.S3_MANAGED,
      enforceSSL: true,
      minimumTLSVersion: 1.2,
      objectOwnership: s3.ObjectOwnership.BUCKET_OWNER_ENFORCED,
      removalPolicy: RemovalPolicy.DESTROY,
      autoDeleteObjects: true,
    });
    // The only origin is the redacted bucket. The letters bucket is never behind CloudFront.
    const distribution = new cloudfront.Distribution(this, 'RedactedCdn', {
      defaultBehavior: {
        origin: origins.S3BucketOrigin.withOriginAccessControl(redactedBucket),
        viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
        allowedMethods: cloudfront.AllowedMethods.ALLOW_GET_HEAD,
        responseHeadersPolicy: cloudfront.ResponseHeadersPolicy.SECURITY_HEADERS,
      },
    });

    // ---------- Email: SES ----------
    const senderIdentity = new ses.EmailIdentity(this, 'SenderIdentity', {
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
        logGroup: logGroup(name),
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
    const listNgoWishesFn = goFn('ListNgoWishesFn', 'listNgoWishes');
    const getNgoProfileFn = goFn('GetNgoProfileFn', 'getNgoProfile');
    const putNgoProfileFn = goFn('PutNgoProfileFn', 'putNgoProfile');

    // AI pipeline stays on Node.js (separate scope).
    const pipelineFn = new nodejs.NodejsFunction(this, 'PipelineFn', {
      entry: path.join(HANDLERS_DIR, 'pipeline.ts'),
      handler: 'handler',
      runtime: lambda.Runtime.NODEJS_26_X,
      timeout: Duration.minutes(2),
      memorySize: 512,
      logGroup: logGroup('PipelineFn'),
      reservedConcurrentExecutions: props.pipelineReservedConcurrency,
      environment: {
        ...commonEnv,
        BEDROCK_MODEL_ID: props.bedrockModelId,
        BEDROCK_REGION: props.bedrockRegion,
      },
    });

    // Permissions: each handler gets only the actions it calls, on the tables it uses.
    // Index ARNs are included only where a handler queries an index.
    const allow = (fn: lambda.IFunction, actions: string[], resources: string[]) =>
      fn.addToRolePolicy(new iam.PolicyStatement({ actions, resources }));
    const indexArn = (name: string) => `${wishesTable.tableArn}/index/${name}`;
    const sesRecipientArns = (props.sesSandboxRecipients ?? []).map((email) =>
      this.formatArn({ service: 'ses', resource: 'identity', resourceName: email }),
    );
    // SES v2 SendEmail, from the verified sender only (plus sandbox demo recipients).
    const sendEmail = new iam.PolicyStatement({
      actions: ['ses:SendEmail'],
      resources: [senderIdentity.emailIdentityArn, ...sesRecipientArns],
    });

    // Presigned PUT for letters/{ngoId}/{uploadId}.{ext}: the URL is signed with this role.
    allow(uploadUrlFn, ['s3:PutObject'], [lettersBucket.arnForObjects('letters/*')]);
    allow(listWishesFn, ['dynamodb:Query'], [indexArn('status-city-index')]);
    allow(getWishFn, ['dynamodb:GetItem'], [wishesTable.tableArn]);
    allow(claimWishFn, ['dynamodb:GetItem', 'dynamodb:UpdateItem'], [wishesTable.tableArn]);
    // The donor profile is created on first claim.
    allow(claimWishFn, ['dynamodb:GetItem', 'dynamodb:PutItem'], [donorsTable.tableArn]);
    allow(claimWishFn, ['dynamodb:GetItem'], [ngosTable.tableArn]);
    claimWishFn.addToRolePolicy(sendEmail); // drop-off address email
    allow(reviewWishFn, ['dynamodb:GetItem', 'dynamodb:UpdateItem'], [wishesTable.tableArn]);
    allow(approveWishFn, ['dynamodb:GetItem', 'dynamodb:UpdateItem'], [wishesTable.tableArn]);
    allow(updateStatusFn, ['dynamodb:GetItem', 'dynamodb:UpdateItem'], [wishesTable.tableArn]);
    allow(updateStatusFn, ['dynamodb:GetItem'], [donorsTable.tableArn]);
    // HeadObject on the redacted thank-you note (needs s3:GetObject).
    allow(updateStatusFn, ['s3:GetObject'], [redactedBucket.arnForObjects('thank-you/*')]);
    updateStatusFn.addToRolePolicy(sendEmail); // thank-you email
    allow(listNgoWishesFn, ['dynamodb:Query'], [indexArn('ngoId-status-index')]);
    allow(getNgoProfileFn, ['dynamodb:GetItem'], [ngosTable.tableArn]);
    allow(putNgoProfileFn, ['dynamodb:UpdateItem'], [ngosTable.tableArn]);

    // AI pipeline (teammate's scope): only what the TODO in pipeline.ts needs. Read the
    // uploaded letter, write the redacted image, create the wish, read its NGO. Add actions
    // here explicitly if the pipeline grows; don't go back to the broad grant* helpers.
    allow(pipelineFn, ['s3:GetObject'], [lettersBucket.arnForObjects('letters/*')]);
    allow(pipelineFn, ['s3:PutObject'], [redactedBucket.arnForObjects('*')]);
    allow(pipelineFn, ['dynamodb:PutItem'], [wishesTable.tableArn]);
    allow(pipelineFn, ['dynamodb:GetItem'], [ngosTable.tableArn]);
    pipelineFn.addToRolePolicy(
      new iam.PolicyStatement({
        // These Textract and Rekognition actions have no resource-level permissions.
        actions: [
          'textract:DetectDocumentText',
          'textract:AnalyzeDocument',
          'rekognition:DetectFaces',
        ],
        resources: ['*'],
      }),
    );
    pipelineFn.addToRolePolicy(
      new iam.PolicyStatement({
        actions: ['bedrock:InvokeModel'],
        resources: [
          `arn:${this.partition}:bedrock:${props.bedrockRegion}::foundation-model/${props.bedrockModelId}`,
        ],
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
      listNgoWishes: listNgoWishesFn,
      getNgoProfile: getNgoProfileFn,
      putNgoProfile: putNgoProfileFn,
    };
    const api = new apigw.SpecRestApi(this, 'Api', {
      restApiName: 'wish-tree-api',
      deployOptions: {
        stageName: 'prod',
        // Access log per request: ids, route, status, latency. No IP, user, headers or body.
        accessLogDestination: new apigw.LogGroupLogDestination(logGroup('ApiAccess')),
        accessLogFormat: apigw.AccessLogFormat.custom(
          JSON.stringify({
            requestId: apigw.AccessLogField.contextRequestId(),
            time: apigw.AccessLogField.contextRequestTime(),
            method: apigw.AccessLogField.contextHttpMethod(),
            resource: apigw.AccessLogField.contextResourcePath(),
            status: apigw.AccessLogField.contextStatus(),
            latencyMs: apigw.AccessLogField.contextResponseLatency(),
            error: apigw.AccessLogField.contextErrorResponseType(),
          }),
        ),
        throttlingRateLimit: API_THROTTLE.stage.rateLimit,
        throttlingBurstLimit: API_THROTTLE.stage.burstLimit,
        methodOptions: Object.fromEntries(
          Object.entries(API_THROTTLE.methods).map(([route, t]) => [
            route,
            { throttlingRateLimit: t.rateLimit, throttlingBurstLimit: t.burstLimit },
          ]),
        ),
      },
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

    acceptNagFindings(this, {
      userPool,
      api,
      distribution,
      accessLogsBucket,
      uploadUrlFn,
      updateStatusFn,
      pipelineFn,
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

/**
 * cdk-nag findings we accept, each with the reason. Everything else must be fixed.
 * Listed in the README under "Template checks".
 */
function acceptNagFindings(
  stack: Stack,
  c: {
    userPool: cognito.UserPool;
    api: apigw.SpecRestApi;
    distribution: cloudfront.Distribution;
    accessLogsBucket: s3.Bucket;
    uploadUrlFn: lambda.IFunction;
    updateStatusFn: lambda.IFunction;
    pipelineFn: lambda.IFunction;
  },
) {
  const ack = (scope: Construct, id: string, reason: string) =>
    Validations.of(scope).acknowledge({ id, reason });

  // Stack-wide
  ack(
    stack,
    'AwsSolutions-IAM4[Policy::arn:<AWS::Partition>:iam::aws:policy/service-role/AWSLambdaBasicExecutionRole]',
    'Only grants CloudWatch Logs writes. Each function has its own log group with 2-week retention.',
  );

  // Cognito
  ack(
    c.userPool,
    'AwsSolutions-COG2',
    'MFA is optional (app-based) so donors can sign up in a demo. NGO staff should enable it.',
  );
  ack(
    c.userPool,
    'AwsSolutions-COG8',
    'The Plus feature plan is billed per user and does not fit the $10 budget.',
  );

  // API Gateway
  ack(
    c.api,
    'AwsSolutions-APIG2',
    'Request validators are set in the OpenAPI definition (x-amazon-apigateway-request-validator), which cdk-nag cannot see.',
  );
  ack(
    c.api,
    'AwsSolutions-APIG3',
    'WAF costs about $5+ a month per web ACL, over budget. Stage and method throttling limit abuse instead.',
  );
  ack(
    c.api,
    'AwsSolutions-APIG6',
    'Execution logs go to a log group CDK cannot set retention on, and INFO level can log request bodies (kids data). Access logs are on instead.',
  );
  ack(
    c.api,
    'AwsSolutions-IAM4[Policy::arn:<AWS::Partition>:iam::aws:policy/service-role/AmazonAPIGatewayPushToCloudWatchLogs]',
    'Account-level role API Gateway needs to write access logs. AWS documents this managed policy for it.',
  );

  // CloudFront (serves only the redacted bucket)
  ack(c.distribution, 'AwsSolutions-CFR1', 'No country restriction needed for redacted images.');
  ack(
    c.distribution,
    'AwsSolutions-CFR2',
    'WAF is over budget. The distribution serves only redacted, public-by-design images.',
  );
  ack(
    c.distribution,
    'AwsSolutions-CFR3',
    'Standard logging needs an ACL-enabled bucket. The origin bucket has S3 access logs instead.',
  );
  ack(
    c.distribution,
    'AwsSolutions-CFR4',
    'Uses the default *.cloudfront.net certificate, which cannot set a minimum TLS version. Needs a custom domain and ACM cert.',
  );

  // S3
  ack(c.accessLogsBucket, 'AwsSolutions-S1', 'This is the access log bucket itself.');

  // IAM wildcards that cannot be narrowed further
  ack(
    c.uploadUrlFn,
    'AwsSolutions-IAM5[Resource::<LettersBucket5C5556DC.Arn>/letters/*]',
    'Keys hold a random upload id, so the role needs the letters/ prefix. The handler adds the caller NGO id to the key.',
  );
  ack(
    c.updateStatusFn,
    'AwsSolutions-IAM5[Resource::<RedactedBucket083B01E6.Arn>/thank-you/*]',
    'Checks that a thank-you note exists; keys are per wish under thank-you/.',
  );
  ack(
    c.pipelineFn,
    'AwsSolutions-IAM5[Resource::<LettersBucket5C5556DC.Arn>/letters/*]',
    'Reads any uploaded letter under letters/; keys are not known in advance.',
  );
  ack(
    c.pipelineFn,
    'AwsSolutions-IAM5[Resource::<RedactedBucket083B01E6.Arn>/*]',
    'Writes redacted images; the key layout belongs to the pipeline, which is not written yet.',
  );
  ack(
    c.pipelineFn,
    'AwsSolutions-IAM5[Resource::*]',
    'textract:DetectDocumentText, textract:AnalyzeDocument and rekognition:DetectFaces do not support resource-level permissions.',
  );
}
