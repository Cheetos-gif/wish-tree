import { readFileSync } from 'node:fs';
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
  aws_cloudwatch as cloudwatch,
  aws_cloudwatch_actions as cwActions,
  aws_cognito as cognito,
  aws_dynamodb as dynamodb,
  aws_iam as iam,
  aws_lambda as lambda,
  aws_lambda_event_sources as eventSources,
  aws_lambda_nodejs as nodejs,
  aws_logs as logs,
  aws_s3 as s3,
  aws_ses as ses,
  aws_sns as sns,
  aws_sns_subscriptions as snsSubs,
  aws_sqs as sqs,
} from 'aws-cdk-lib';
import { GoFunction } from '@aws-cdk/aws-lambda-go-alpha';
import type { Construct } from 'constructs';
import { buildApiDefinition } from './api-definition';
import { bedrockModelArns, inferenceProfileModel } from './config';
import { SPA_REWRITE_SOURCE, appSecurityHeaders } from './security-headers';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const BACKEND_DIR = path.join(ROOT_DIR, 'backend');
const HANDLERS_DIR = path.join(BACKEND_DIR, 'src/handlers');
const SPEC_PATH = path.join(ROOT_DIR, 'openapi/openapi.yaml');
const AMPLIFY_BUILD_SPEC = path.join(ROOT_DIR, 'amplify.yml');

export interface WishTreeStackProps extends StackProps {
  /** Short name (dev, prod) used in every fixed resource name, so stages share an account. */
  stage: string;
  /** Git branch the Amplify app builds. */
  amplifyBranch: string;
  sesSenderEmail: string;
  /** `api` serves redacted images through API Gateway instead of CloudFront. */
  cdnMode: 'cloudfront' | 'api';
  /**
   * Verify this whole domain in SES (Easy DKIM) instead of the single sender address. Use it
   * when the sender mailbox cannot receive the verification email. The sender address must
   * be inside this domain. Add the DKIM CNAME records from the stack outputs to your DNS.
   */
  sesSenderDomain?: string;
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
  /**
   * VAPID public key for Web Push. Unset: push notifications are off. The private key is an
   * SSM SecureString at /wish-tree/<stage>/vapid-private-key, created by hand (docs/operations/deploy.md).
   */
  vapidPublicKey?: string;
}

/** API Gateway limits. Low on purpose: a hackathon demo on a $10 budget. */
export const API_THROTTLE = {
  stage: { rateLimit: 10, burstLimit: 20 },
  // Claims send email and write two tables; uploads start the paid AI pipeline.
  methods: {
    '/wishes/{wishId}/claim/POST': { rateLimit: 2, burstLimit: 5 },
    '/upload-url/POST': { rateLimit: 2, burstLimit: 5 },
    // Each test sends a notification to every device of the caller.
    '/push/test/POST': { rateLimit: 1, burstLimit: 2 },
    '/push/subscriptions/PUT': { rateLimit: 2, burstLimit: 5 },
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
  'rejectReason',
];

/** Attributes the donorId-claimedAt index copies: what the donor view (DonorWish) needs. */
const DONOR_INDEX_ATTRIBUTES = [
  'status',
  'city',
  'wishText',
  'childAge',
  'giftIdea',
  'giftPrice',
  'redactedImageUrl',
  'thankYouNoteUrl',
  'createdAt',
  'updatedAt',
  'giftReceivedAt',
  'deliveredAt',
];

export class WishTreeStack extends Stack {
  constructor(scope: Construct, id: string, props: WishTreeStackProps) {
    super(scope, id, props);
    // Prefix for resources that need a readable, fixed name.
    const name = (suffix: string) => `wish-tree-${props.stage}-${suffix}`;

    // Lambda defaults: two-week logs, bounded timeouts.
    const logGroup = (name: string) =>
      new logs.LogGroup(this, `${name}Logs`, {
        retention: logs.RetentionDays.TWO_WEEKS,
        removalPolicy: RemovalPolicy.DESTROY,
      });

    // ---------- Auth: Cognito user pool + groups ----------
    const userPool = new cognito.UserPool(this, 'UserPool', {
      userPoolName: name('users'),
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
      // SRP only: the password never leaves the browser. No custom or plain-password flows.
      authFlows: { userSrp: true },
      preventUserExistenceErrors: true,
      // The app keeps the tokens in sessionStorage, where a script on the page can read them
      // (docs/operations/security.md). Short lifetimes limit what a stolen copy is worth: the
      // ID and access tokens (Cognito's default is an hour) stop working after 15 minutes, and the
      // refresh token (default 30 days) after a day. The app refreshes by itself while the tab is
      // in use. Sign-out revokes the refresh token, which needs revocation enabled here.
      accessTokenValidity: Duration.minutes(15),
      idTokenValidity: Duration.minutes(15),
      refreshTokenValidity: Duration.days(1),
      enableTokenRevocation: true,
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
      tableName: name('wishes'),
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
    // A donor's claimed wishes, newest first (My wishes). Sparse: only claimed wishes have
    // a donorId. Added before the first deploy: a new GSI on a live table needs a backfill.
    wishesTable.addGlobalSecondaryIndex({
      indexName: 'donorId-claimedAt-index',
      partitionKey: { name: 'donorId', type: dynamodb.AttributeType.STRING },
      sortKey: { name: 'claimedAt', type: dynamodb.AttributeType.STRING },
      projectionType: dynamodb.ProjectionType.INCLUDE,
      nonKeyAttributes: DONOR_INDEX_ATTRIBUTES,
    });
    const ngosTable = new dynamodb.Table(this, 'NgosTable', {
      tableName: name('ngos'),
      partitionKey: { name: 'ngoId', type: dynamodb.AttributeType.STRING },
      ...tableDefaults,
    });
    const donorsTable = new dynamodb.Table(this, 'DonorsTable', {
      tableName: name('donors'),
      partitionKey: { name: 'donorId', type: dynamodb.AttributeType.STRING },
      ...tableDefaults,
    });
    // Web Push subscriptions: one item per browser of a user. NGO staff items carry ngoId,
    // so the worker can find every device of one NGO (sparse index).
    const pushTable = new dynamodb.Table(this, 'PushSubscriptionsTable', {
      tableName: name('push-subscriptions'),
      partitionKey: { name: 'userId', type: dynamodb.AttributeType.STRING },
      sortKey: { name: 'subscriptionId', type: dynamodb.AttributeType.STRING },
      ...tableDefaults,
    });
    pushTable.addGlobalSecondaryIndex({
      indexName: 'ngoId-index',
      partitionKey: { name: 'ngoId', type: dynamodb.AttributeType.STRING },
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
          // Browser uploads with the presigned POST form. The policy pins the key, the
          // content type and the size (10 MB).
          allowedMethods: [s3.HttpMethods.POST],
          allowedOrigins: [props.frontendOrigin],
          allowedHeaders: [],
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
    let distribution: cloudfront.Distribution | undefined;
    let imageApi: apigw.RestApi | undefined;
    let imageRole: iam.Role | undefined;
    let cdnOrigin: string;
    let cdnUrl: string;
    if (props.cdnMode === 'cloudfront') {
      distribution = new cloudfront.Distribution(this, 'RedactedCdn', {
        defaultBehavior: {
          origin: origins.S3BucketOrigin.withOriginAccessControl(redactedBucket),
          viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
          allowedMethods: cloudfront.AllowedMethods.ALLOW_GET_HEAD,
          responseHeadersPolicy: cloudfront.ResponseHeadersPolicy.SECURITY_HEADERS,
        },
      });
      cdnOrigin = `https://${distribution.distributionDomainName}`;
      cdnUrl = cdnOrigin;
    } else {
      // CloudFront-free path. A separate API (no Lambda, so no dependency cycle with the main
      // API) reads the redacted bucket directly. The role can read only wishes/* and thank-you/*.
      imageRole = new iam.Role(this, 'ImageApiRole', {
        assumedBy: new iam.ServicePrincipal('apigateway.amazonaws.com'),
      });
      imageRole.addToPolicy(
        new iam.PolicyStatement({
          actions: ['s3:GetObject'],
          resources: [
            redactedBucket.arnForObjects('wishes/*'),
            redactedBucket.arnForObjects('thank-you/*'),
          ],
        }),
      );
      imageApi = new apigw.RestApi(this, 'ImageApi', {
        restApiName: name('images'),
        description: 'Public read of redacted images only.',
        endpointTypes: [apigw.EndpointType.REGIONAL],
        binaryMediaTypes: ['image/*'],
        cloudWatchRole: false,
        deployOptions: {
          stageName: 'img',
          throttlingRateLimit: 100,
          throttlingBurstLimit: 200,
          accessLogDestination: new apigw.LogGroupLogDestination(logGroup('ImageApiAccess')),
          accessLogFormat: apigw.AccessLogFormat.custom(
            JSON.stringify({
              requestId: apigw.AccessLogField.contextRequestId(),
              time: apigw.AccessLogField.contextRequestTime(),
              status: apigw.AccessLogField.contextStatus(),
              latencyMs: apigw.AccessLogField.contextResponseLatency(),
            }),
          ),
        },
      });
      const imageHeaders = {
        'method.response.header.Content-Type': 'integration.response.header.Content-Type',
        'method.response.header.Cache-Control': "'public, max-age=86400'",
        'method.response.header.X-Content-Type-Options': "'nosniff'",
      };
      imageApi.root.addResource('{key+}').addMethod(
        'GET',
        new apigw.AwsIntegration({
          service: 's3',
          integrationHttpMethod: 'GET',
          path: `${redactedBucket.bucketName}/{key}`,
          options: {
            credentialsRole: imageRole,
            requestParameters: { 'integration.request.path.key': 'method.request.path.key' },
            integrationResponses: [
              { statusCode: '200', responseParameters: imageHeaders },
              // S3 answers 403 for a missing key when the role cannot list the bucket.
              {
                statusCode: '404',
                selectionPattern: '4\\d\\d',
                responseTemplates: {
                  'application/json': '{"error":{"code":"not_found","message":"No such image."}}',
                },
              },
            ],
          },
        }),
        {
          authorizationType: apigw.AuthorizationType.NONE,
          requestParameters: { 'method.request.path.key': true },
          methodResponses: [
            {
              statusCode: '200',
              responseParameters: Object.fromEntries(
                Object.keys(imageHeaders).map((h) => [h, true]),
              ),
            },
            { statusCode: '404' },
          ],
        },
      );
      cdnOrigin = `https://${imageApi.restApiId}.execute-api.${this.region}.${this.urlSuffix}`;
      cdnUrl = `${cdnOrigin}/img`;
    }

    // ---------- Email: SES ----------
    if (props.sesSenderDomain && !props.sesSenderEmail.endsWith(`@${props.sesSenderDomain}`)) {
      throw new Error('SES_SENDER_EMAIL must be an address inside SES_SENDER_DOMAIN');
    }
    const senderIdentity = new ses.EmailIdentity(this, 'SenderIdentity', {
      identity: props.sesSenderDomain
        ? ses.Identity.domain(props.sesSenderDomain)
        : ses.Identity.email(props.sesSenderEmail),
    });
    if (props.sesSenderDomain) {
      new CfnOutput(this, 'SesDkimRecords', {
        description: 'Add these three CNAME records (name, then value) to DNS for SES DKIM.',
        value: senderIdentity.dkimRecords.map((r) => `${r.name} ${r.value}`).join(' | '),
      });
    }

    // ---------- Queue: drop-off address emails ----------
    // A profile save queues one message per Claimed wish (ids only); a worker sends the
    // emails, so the save never waits on SES. After 5 failed tries a message goes to the DLQ.
    const dropOffDlq = new sqs.Queue(this, 'DropOffDlq', {
      retentionPeriod: Duration.days(14),
      encryption: sqs.QueueEncryption.SQS_MANAGED,
      enforceSSL: true,
    });
    const dropOffQueue = new sqs.Queue(this, 'DropOffQueue', {
      visibilityTimeout: Duration.seconds(90), // AWS advice: 6x the worker's 15 s timeout
      encryption: sqs.QueueEncryption.SQS_MANAGED,
      enforceSSL: true,
      deadLetterQueue: { queue: dropOffDlq, maxReceiveCount: 5 },
    });

    // ---------- Queue: push notifications ----------
    // Claims, status changes and new letters queue one event (ids only); a worker sends the
    // notifications, so no API call waits on a push service.
    const pushDlq = new sqs.Queue(this, 'PushDlq', {
      retentionPeriod: Duration.days(14),
      encryption: sqs.QueueEncryption.SQS_MANAGED,
      enforceSSL: true,
    });
    const pushQueue = new sqs.Queue(this, 'PushQueue', {
      visibilityTimeout: Duration.seconds(360), // AWS advice: 6x the worker's 60 s timeout
      encryption: sqs.QueueEncryption.SQS_MANAGED,
      enforceSSL: true,
      deadLetterQueue: { queue: pushDlq, maxReceiveCount: 5 },
    });
    const vapidKeyParam = `/wish-tree/${props.stage}/vapid-private-key`;

    // ---------- Lambdas ----------
    const commonEnv = {
      WISHES_TABLE: wishesTable.tableName,
      NGOS_TABLE: ngosTable.tableName,
      DONORS_TABLE: donorsTable.tableName,
      LETTERS_BUCKET: lettersBucket.bucketName,
      REDACTED_BUCKET: redactedBucket.bucketName,
      CDN_URL: cdnUrl,
      SES_SENDER_EMAIL: props.sesSenderEmail,
      DROP_OFF_QUEUE_URL: dropOffQueue.queueUrl,
      PUSH_SUBSCRIPTIONS_TABLE: pushTable.tableName,
      PUSH_QUEUE_URL: pushQueue.queueUrl,
      ...(props.vapidPublicKey ? { VAPID_PUBLIC_KEY: props.vapidPublicKey } : {}),
    };
    // API handlers: Go on provided.al2023 / arm64, one binary per backend/cmd/<operationId>.
    const goFn = (name: string, operationId: string, timeout = Duration.seconds(15)) =>
      new GoFunction(this, name, {
        entry: path.join(BACKEND_DIR, 'cmd', operationId),
        moduleDir: BACKEND_DIR,
        runtime: lambda.Runtime.PROVIDED_AL2023,
        architecture: lambda.Architecture.ARM_64,
        timeout,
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
    const rejectWishFn = goFn('RejectWishFn', 'rejectWish');
    const getNgoWishFn = goFn('GetNgoWishFn', 'getNgoWish');
    const listMyWishesFn = goFn('ListMyWishesFn', 'listMyWishes');
    const getMyWishFn = goFn('GetMyWishFn', 'getMyWish');
    const getPushConfigFn = goFn('GetPushConfigFn', 'getPushConfig');
    const savePushSubscriptionFn = goFn('SavePushSubscriptionFn', 'savePushSubscription');
    const deletePushSubscriptionFn = goFn('DeletePushSubscriptionFn', 'deletePushSubscription');
    const sendTestPushFn = goFn('SendTestPushFn', 'sendTestPush');
    // Not an API route: fed by the push queue. Sends to each device in turn, so it gets longer.
    const sendPushNotificationsFn = goFn(
      'SendPushNotificationsFn',
      'sendPushNotifications',
      Duration.seconds(60),
    );
    sendPushNotificationsFn.addEnvironment('VAPID_PRIVATE_KEY_PARAM', vapidKeyParam);
    sendPushNotificationsFn.addEnvironment('USER_POOL_ID', userPool.userPoolId);
    sendPushNotificationsFn.addEventSource(
      new eventSources.SqsEventSource(pushQueue, { batchSize: 5, reportBatchItemFailures: true }),
    );
    // Not an API route: fed by the drop-off queue.
    const sendDropOffEmailsFn = goFn('SendDropOffEmailsFn', 'sendDropOffEmails');
    sendDropOffEmailsFn.addEventSource(
      new eventSources.SqsEventSource(dropOffQueue, {
        batchSize: 10,
        reportBatchItemFailures: true,
      }),
    );

    // A letter the pipeline cannot process (after Lambda's two retries) lands here, so it is
    // never lost silently. The alarm fires on the first message and emails the same address
    // as the budget alerts. AI extraction failures do not end up here: the pipeline turns
    // them into a wish for manual entry.
    const pipelineDlq = new sqs.Queue(this, 'PipelineDlq', {
      retentionPeriod: Duration.days(14),
      encryption: sqs.QueueEncryption.SQS_MANAGED,
      enforceSSL: true,
    });
    const pipelineAlertTopic = new sns.Topic(this, 'PipelineAlertTopic', { enforceSSL: true });
    // The recipient must click the confirmation link AWS emails once; until then no alert is sent.
    pipelineAlertTopic.addSubscription(new snsSubs.EmailSubscription(props.budgetAlertEmail));
    const pipelineDlqAlarm = new cloudwatch.Alarm(this, 'PipelineDlqAlarm', {
      alarmDescription: 'A letter or thank-you note could not be processed. Check PipelineFn logs.',
      metric: pipelineDlq.metricApproximateNumberOfMessagesVisible({
        period: Duration.minutes(5),
      }),
      threshold: 1,
      evaluationPeriods: 1,
      comparisonOperator: cloudwatch.ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
      treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
    });
    pipelineDlqAlarm.addAlarmAction(new cwActions.SnsAction(pipelineAlertTopic));
    // enforceSSL replaces SNS's default topic policy, so CloudWatch needs an explicit allow.
    pipelineAlertTopic.addToResourcePolicy(
      new iam.PolicyStatement({
        principals: [new iam.ServicePrincipal('cloudwatch.amazonaws.com')],
        actions: ['sns:Publish'],
        resources: [pipelineAlertTopic.topicArn],
        conditions: { ArnEquals: { 'aws:SourceArn': pipelineDlqAlarm.alarmArn } },
      }),
    );

    // SSM SecureString with the Gemini API key, created by hand (docs/architecture/ai-pipeline.md).
    // It sends letter photos outside AWS, so leave it unset for real children's data (#12).
    const geminiKeyParam = `/wish-tree/${props.stage}/gemini-api-key`;

    // AI pipeline stays on Node.js (separate scope).
    const pipelineFn = new nodejs.NodejsFunction(this, 'PipelineFn', {
      entry: path.join(HANDLERS_DIR, 'pipeline.ts'),
      handler: 'handler',
      runtime: lambda.Runtime.NODEJS_26_X,
      timeout: Duration.minutes(2),
      memorySize: 512,
      logGroup: logGroup('PipelineFn'),
      reservedConcurrentExecutions: props.pipelineReservedConcurrency,
      deadLetterQueue: pipelineDlq,
      environment: {
        ...commonEnv,
        BEDROCK_MODEL_ID: props.bedrockModelId,
        BEDROCK_REGION: props.bedrockRegion,
        // Gemini fallback for when Bedrock fails (issue #36). Off until this SecureString exists.
        GEMINI_API_KEY_PARAM: geminiKeyParam,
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

    // Presigned POST for letters/{ngoId}/... and thank-you/{ngoId}/...: signed with this role.
    allow(
      uploadUrlFn,
      ['s3:PutObject'],
      [lettersBucket.arnForObjects('letters/*'), lettersBucket.arnForObjects('thank-you/*')],
    );
    // A thank-you upload checks the wish is the caller's and claimed.
    allow(uploadUrlFn, ['dynamodb:GetItem'], [wishesTable.tableArn]);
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
    // Saving an address queues an email per Claimed wish: read the old profile, list the
    // NGO's claimed wishes, queue them (SendMessageBatch needs sqs:SendMessage).
    allow(putNgoProfileFn, ['dynamodb:GetItem', 'dynamodb:UpdateItem'], [ngosTable.tableArn]);
    allow(putNgoProfileFn, ['dynamodb:Query'], [indexArn('ngoId-status-index')]);
    allow(putNgoProfileFn, ['sqs:SendMessage'], [dropOffQueue.queueArn]);
    // The worker reads the wish, the NGO's current address and the donor, then emails.
    // The SQS event source grants it the receive and delete actions on the queue.
    allow(
      sendDropOffEmailsFn,
      ['dynamodb:GetItem'],
      [wishesTable.tableArn, ngosTable.tableArn, donorsTable.tableArn],
    );
    sendDropOffEmailsFn.addToRolePolicy(sendEmail);
    allow(rejectWishFn, ['dynamodb:GetItem', 'dynamodb:UpdateItem'], [wishesTable.tableArn]);
    // A rejected letter's original photo is deleted.
    allow(rejectWishFn, ['s3:DeleteObject'], [lettersBucket.arnForObjects('letters/*')]);
    // ...and its public redacted image, under the wishes/ prefix the pipeline writes to.
    allow(rejectWishFn, ['s3:DeleteObject'], [redactedBucket.arnForObjects('wishes/*')]);
    allow(getNgoWishFn, ['dynamodb:GetItem'], [wishesTable.tableArn]);
    // Presigned GET of the original letter for the review screen.
    allow(getNgoWishFn, ['s3:GetObject'], [lettersBucket.arnForObjects('letters/*')]);
    allow(listMyWishesFn, ['dynamodb:Query'], [indexArn('donorId-claimedAt-index')]);
    allow(getMyWishFn, ['dynamodb:GetItem'], [wishesTable.tableArn, ngosTable.tableArn]);

    // Push notifications. Saving counts the caller's devices first (Query on the base table).
    allow(savePushSubscriptionFn, ['dynamodb:Query', 'dynamodb:PutItem'], [pushTable.tableArn]);
    allow(deletePushSubscriptionFn, ['dynamodb:DeleteItem'], [pushTable.tableArn]);
    // Every function that triggers a notification queues an event.
    for (const fn of [sendTestPushFn, claimWishFn, updateStatusFn, pipelineFn]) {
      allow(fn, ['sqs:SendMessage'], [pushQueue.queueArn]);
    }
    // The worker finds the devices (by user, or by NGO on the index) and deletes expired ones.
    allow(
      sendPushNotificationsFn,
      ['dynamodb:Query'],
      [pushTable.tableArn, `${pushTable.tableArn}/index/ngoId-index`],
    );
    allow(sendPushNotificationsFn, ['dynamodb:DeleteItem'], [pushTable.tableArn]);
    // Before an NGO notification it checks each subscriber is still staff of that NGO
    // (ngo group and custom:ngoId), so someone removed from an NGO stops getting them.
    allow(
      sendPushNotificationsFn,
      ['cognito-idp:AdminGetUser', 'cognito-idp:AdminListGroupsForUser'],
      [userPool.userPoolArn],
    );
    // The private key, a SecureString under the AWS managed key (its key policy allows SSM use).
    allow(
      sendPushNotificationsFn,
      ['ssm:GetParameter'],
      [
        this.formatArn({
          service: 'ssm',
          resource: 'parameter',
          resourceName: vapidKeyParam.slice(1),
        }),
      ],
    );

    // AI pipeline (teammate's scope): only what the TODO in pipeline.ts needs. Read the
    // uploaded letter, write the redacted image, create the wish, read its NGO. Add actions
    // here explicitly if the pipeline grows; don't go back to the broad grant* helpers.
    allow(
      pipelineFn,
      ['s3:GetObject'],
      [lettersBucket.arnForObjects('letters/*'), lettersBucket.arnForObjects('thank-you/*')],
    );
    // Only the two prefixes the pipeline writes (backend/src/handlers/pipeline/keys.ts).
    allow(
      pipelineFn,
      ['s3:PutObject'],
      [redactedBucket.arnForObjects('wishes/*'), redactedBucket.arnForObjects('thank-you/*')],
    );
    allow(pipelineFn, ['dynamodb:PutItem'], [wishesTable.tableArn]);
    allow(pipelineFn, ['dynamodb:GetItem'], [ngosTable.tableArn]);
    pipelineFn.addToRolePolicy(
      new iam.PolicyStatement({
        // This Rekognition action has no resource-level permissions.
        actions: ['rekognition:DetectFaces'],
        resources: ['*'],
      }),
    );
    pipelineFn.addToRolePolicy(
      new iam.PolicyStatement({
        actions: ['bedrock:InvokeModel'],
        resources: bedrockModelArns(
          this.partition,
          this.account,
          props.bedrockRegion,
          props.bedrockModelId,
        ),
      }),
    );

    // The Gemini API key, a SecureString under the AWS managed key (its key policy allows SSM
    // use), so no kms:Decrypt grant. Read only after Bedrock fails.
    allow(
      pipelineFn,
      ['ssm:GetParameter'],
      [
        this.formatArn({
          service: 'ssm',
          resource: 'parameter',
          resourceName: geminiKeyParam.slice(1),
        }),
      ],
    );

    // Pipeline triggers: new letters, and thank-you notes to redact into the public bucket
    // (see the contract in backend/src/handlers/pipeline.ts).
    pipelineFn.addEventSource(
      new eventSources.S3EventSource(lettersBucket, {
        events: [s3.EventType.OBJECT_CREATED],
        filters: [{ prefix: 'letters/' }],
      }),
    );
    pipelineFn.addEventSource(
      new eventSources.S3EventSource(lettersBucket, {
        events: [s3.EventType.OBJECT_CREATED],
        filters: [{ prefix: 'thank-you/' }],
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
      rejectWish: rejectWishFn,
      getNgoWish: getNgoWishFn,
      listMyWishes: listMyWishesFn,
      getMyWish: getMyWishFn,
      getPushConfig: getPushConfigFn,
      savePushSubscription: savePushSubscriptionFn,
      deletePushSubscription: deletePushSubscriptionFn,
      sendTestPush: sendTestPushFn,
    };
    const api = new apigw.SpecRestApi(this, 'Api', {
      restApiName: name('api'),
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
    // The image API logs access too. API Gateway needs the account-level log role (created with
    // the main API) before any stage can enable access logs, so create the stage after it.
    if (imageApi) imageApi.deploymentStage.node.addDependency(api);
    // Group membership (ngo / donor) is enforced in the handlers from the cognito:groups claim.
    for (const [operationId, f] of Object.entries(apiFunctions)) {
      f.addPermission(`${operationId}ApiInvoke`, {
        principal: new iam.ServicePrincipal('apigateway.amazonaws.com'),
        sourceArn: api.arnForExecuteApi(),
      });
    }

    // ---------- Hosting: Amplify (connect the GitHub repo in the Amplify console) ----------
    const amplifyApp = new amplify.CfnApp(this, 'AmplifyApp', {
      name: name('web'),
      platform: 'WEB',
      // Monorepo build: same file as amplify.yml at the repo root, which Amplify also reads.
      buildSpec: readFileSync(AMPLIFY_BUILD_SPEC, 'utf8'),
      // CSP and other security headers on every page. The CSP allows only this stack's API,
      // Cognito, the CDN and the letters bucket (uploads and the original-letter preview).
      customHeaders: appSecurityHeaders({
        apiOrigin: `https://${api.restApiId}.execute-api.${this.region}.${this.urlSuffix}`,
        cognitoOrigin: `https://cognito-idp.${this.region}.${this.urlSuffix}`,
        cdnOrigin,
        lettersOrigin: `https://${lettersBucket.bucketRegionalDomainName}`,
      }),
      customRules: [
        // SPA fallback for React Router
        {
          source: SPA_REWRITE_SOURCE,
          target: '/index.html',
          status: '200',
        },
      ],
      environmentVariables: [
        { name: 'VITE_AWS_REGION', value: this.region },
        { name: 'VITE_API_URL', value: api.url },
        { name: 'VITE_COGNITO_USER_POOL_ID', value: userPool.userPoolId },
        { name: 'VITE_COGNITO_CLIENT_ID', value: userPoolClient.userPoolClientId },
        { name: 'VITE_CDN_URL', value: cdnUrl },
        { name: 'AMPLIFY_MONOREPO_APP_ROOT', value: 'frontend' },
      ],
    });
    new amplify.CfnBranch(this, 'AmplifyMainBranch', {
      appId: amplifyApp.attrAppId,
      branchName: props.amplifyBranch,
      enableAutoBuild: true,
    });

    // ---------- Cost guard: $10 monthly budget ----------
    new budgets.CfnBudget(this, 'MonthlyBudget', {
      budget: {
        budgetName: name('monthly-10usd'),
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
      imageApi,
      imageRole,
      accessLogsBucket,
      uploadUrlFn,
      updateStatusFn,
      pipelineFn,
      pipelineAlertTopic,
      rejectWishFn,
      getNgoWishFn,
      bedrockModelId: props.bedrockModelId,
    });

    // ---------- Outputs (copy into .env as VITE_*) ----------
    new CfnOutput(this, 'ApiUrl', { value: api.url });
    new CfnOutput(this, 'UserPoolId', { value: userPool.userPoolId });
    new CfnOutput(this, 'UserPoolClientId', { value: userPoolClient.userPoolClientId });
    new CfnOutput(this, 'CdnUrl', { value: cdnUrl });
    new CfnOutput(this, 'LettersBucketName', { value: lettersBucket.bucketName });
    new CfnOutput(this, 'RedactedBucketName', { value: redactedBucket.bucketName });
    new CfnOutput(this, 'WishesTableName', { value: wishesTable.tableName });
    new CfnOutput(this, 'NgosTableName', { value: ngosTable.tableName });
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
    distribution?: cloudfront.Distribution;
    imageApi?: apigw.RestApi;
    imageRole?: iam.Role;
    accessLogsBucket: s3.Bucket;
    uploadUrlFn: lambda.IFunction;
    updateStatusFn: lambda.IFunction;
    pipelineFn: lambda.IFunction;
    rejectWishFn: lambda.IFunction;
    getNgoWishFn: lambda.IFunction;
    bedrockModelId: string;
    pipelineAlertTopic: sns.ITopic;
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
  if (c.distribution) {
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
  }

  // Image API (CDN_MODE=api): public read of redacted images only
  if (c.imageApi) {
    ack(
      c.imageApi,
      'AwsSolutions-APIG2',
      'The only route is a GET with a path key. The role limits it to wishes/* and thank-you/*.',
    );
    ack(
      c.imageApi,
      'AwsSolutions-APIG3',
      'WAF is over budget. The API serves only redacted, public-by-design images.',
    );
    ack(
      c.imageApi,
      'AwsSolutions-APIG4',
      'Redacted images are public by design (same as the CloudFront path). No authorizer.',
    );
    ack(c.imageApi, 'AwsSolutions-COG4', 'No Cognito authorizer: redacted images are public.');
    ack(
      c.imageApi,
      'AwsSolutions-APIG6',
      'Access logs are on. Execution logging needs the account-level API Gateway log role and adds little for a single S3 read route.',
    );
  }
  if (c.imageRole) {
    ack(
      c.imageRole,
      'AwsSolutions-IAM5[Resource::<RedactedBucket083B01E6.Arn>/wishes/*]',
      'Read access to the redacted wishes prefix, objects only.',
    );
    ack(
      c.imageRole,
      'AwsSolutions-IAM5[Resource::<RedactedBucket083B01E6.Arn>/thank-you/*]',
      'Read access to the redacted thank-you prefix, objects only.',
    );
  }

  // S3
  ack(c.accessLogsBucket, 'AwsSolutions-S1', 'This is the access log bucket itself.');

  // IAM wildcards that cannot be narrowed further
  ack(
    c.uploadUrlFn,
    'AwsSolutions-IAM5[Resource::<LettersBucket5C5556DC.Arn>/letters/*]',
    'Keys hold a random upload id, so the role needs the letters/ prefix. The handler adds the caller NGO id to the key.',
  );
  ack(
    c.uploadUrlFn,
    'AwsSolutions-IAM5[Resource::<LettersBucket5C5556DC.Arn>/thank-you/*]',
    'Thank-you note originals: random upload id under thank-you/{ngoId}/{wishId}/. The handler checks the caller owns the wish.',
  );
  ack(
    c.rejectWishFn,
    'AwsSolutions-IAM5[Resource::<LettersBucket5C5556DC.Arn>/letters/*]',
    'Deletes the original photo of a rejected letter; the key is read from the wish the caller owns.',
  );
  ack(
    c.rejectWishFn,
    'AwsSolutions-IAM5[Resource::<RedactedBucket083B01E6.Arn>/wishes/*]',
    'Deletes the public redacted image of a rejected letter; the key is read from the wish the caller owns.',
  );
  ack(
    c.getNgoWishFn,
    'AwsSolutions-IAM5[Resource::<LettersBucket5C5556DC.Arn>/letters/*]',
    'Signs a 5-minute GET URL of the original letter for its owning NGO; the key is read from the wish.',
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
    'AwsSolutions-IAM5[Resource::<LettersBucket5C5556DC.Arn>/thank-you/*]',
    'Reads uploaded thank-you notes to redact them; keys are not known in advance.',
  );
  ack(
    c.pipelineFn,
    'AwsSolutions-IAM5[Resource::<RedactedBucket083B01E6.Arn>/wishes/*]',
    'Writes redacted letters at wishes/{ngoId}/{uploadId}; upload ids are random, so keys are not known in advance.',
  );
  ack(
    c.pipelineFn,
    'AwsSolutions-IAM5[Resource::<RedactedBucket083B01E6.Arn>/thank-you/*]',
    'Writes redacted thank-you notes at thank-you/{wishId}/{uploadId}; upload ids are random.',
  );
  ack(
    c.pipelineFn,
    'AwsSolutions-IAM5[Resource::*]',
    'rekognition:DetectFaces does not support resource-level permissions.',
  );
  ack(
    c.pipelineAlertTopic,
    'AwsSolutions-SNS2',
    'The topic carries only an alarm name and its numbers. A customer-managed key costs about $1 a month, which the $10 budget has no room for.',
  );
  // Only for a cross-region inference profile id (apac., us., ...): see bedrockModelArns.
  const crossRegionModel = inferenceProfileModel(c.bedrockModelId);
  if (crossRegionModel) {
    ack(
      c.pipelineFn,
      `AwsSolutions-IAM5[Resource::arn:<AWS::Partition>:bedrock:*::foundation-model/${crossRegionModel}]`,
      'A cross-region inference profile may run the model in any region of its geography. Scoped to this one model.',
    );
  }
}
