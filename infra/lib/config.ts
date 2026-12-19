/**
 * Deploy settings read from the environment (.env at the repo root). Pure, so the rules can
 * be tested without synthesizing a stack.
 */

export const DEFAULT_REGION = 'ap-south-1';
export const DEFAULT_STAGE = 'dev';

export interface DeployConfig {
  /** Short name that keeps two copies of the stack apart in one account (dev, prod, ...). */
  stage: string;
  /** Region for everything except Bedrock. */
  region: string;
  account?: string;
  sesSenderEmail: string;
  /**
   * How redacted images reach browsers. `cloudfront` (default) uses a CloudFront distribution.
   * `api` serves them through a small public API Gateway in front of the redacted bucket, for
   * accounts where CloudFront is not yet available (see the README, "Account limits").
   */
  cdnMode: 'cloudfront' | 'api';
  /** Verify this whole domain in SES (DKIM) instead of the single sender address. */
  sesSenderDomain?: string;
  budgetAlertEmail: string;
  frontendOrigin: string;
  bedrockModelId: string;
  /** Region the pipeline calls Bedrock in. Defaults to `region`. */
  bedrockRegion: string;
  sesSandboxRecipients: string[];
  pipelineReservedConcurrency?: number;
  /** Git branch Amplify builds. */
  amplifyBranch: string;
  /** VAPID public key for Web Push. Unset: push notifications are off. */
  vapidPublicKey?: string;
}

type Env = Record<string, string | undefined>;

const STAGE_RE = /^[a-z][a-z0-9-]{0,11}$/;
const REGION_RE = /^[a-z]{2}(-gov)?-[a-z]+-\d$/;
const ORIGIN_RE = /^https?:\/\/[^\s,*/]+$/;
/** An uncompressed P-256 public key (65 bytes, starts with 0x04) in base64url. */
const VAPID_PUBLIC_KEY_RE = /^B[A-Za-z0-9_-]{86}$/;

/**
 * Regions a geography inference profile can be called from (global. works anywhere).
 * shortcut: prefix match only, so it catches a profile called from the wrong geography, not
 * every region a model skips; check the model card when this lets a bad region through.
 */
const PROFILE_REGIONS = new Map<string, RegExp>([
  ['us', /^(us-(?!gov-)|ca-)/],
  ['us-gov', /^us-gov-/],
  ['eu', /^eu-/],
  ['apac', /^ap-/],
  ['jp', /^ap-northeast-/],
  ['au', /^ap-southeast-/],
  ['ca', /^ca-/],
]);

export function readConfig(env: Env): DeployConfig {
  const required = (name: string): string => {
    const v = env[name]?.trim();
    if (!v) throw new Error(`Missing env var ${name}. See .env.example`);
    return v;
  };
  const optional = (name: string): string | undefined => env[name]?.trim() || undefined;

  const stage = optional('STAGE') ?? DEFAULT_STAGE;
  if (!STAGE_RE.test(stage)) {
    throw new Error(
      'STAGE must be 1-12 lowercase letters, digits or dashes, starting with a letter',
    );
  }

  // WISH_TREE_REGION, not AWS_REGION: the CLI profile's region must not move the stack by accident.
  const region = optional('WISH_TREE_REGION') ?? DEFAULT_REGION;
  const bedrockRegion = optional('BEDROCK_REGION') ?? region;
  for (const [name, value] of [
    ['WISH_TREE_REGION', region],
    ['BEDROCK_REGION', bedrockRegion],
  ] as const) {
    if (!REGION_RE.test(value)) throw new Error(`${name} must be a region like ap-south-1`);
  }

  // A profile does not exist outside its geography: fail at synth, not on the first letter.
  const bedrockModelId = required('BEDROCK_MODEL_ID');
  const geo = /^([a-z-]+)\./.exec(bedrockModelId)?.[1] ?? '';
  const profileRegions = PROFILE_REGIONS.get(geo);
  if (profileRegions && !profileRegions.test(bedrockRegion)) {
    throw new Error(
      `BEDROCK_MODEL_ID is a ${geo}. inference profile, which cannot be called from ${bedrockRegion}. ` +
        `Set BEDROCK_REGION (or WISH_TREE_REGION) to a region in that geography, or pick another model.`,
    );
  }

  const cdnMode = optional('CDN_MODE') ?? 'cloudfront';
  if (cdnMode !== 'cloudfront' && cdnMode !== 'api') {
    throw new Error('CDN_MODE must be "cloudfront" or "api"');
  }

  // API Gateway and S3 CORS both allow exactly one origin.
  const frontendOrigin = optional('FRONTEND_ORIGIN') ?? 'http://localhost:5173';
  if (!ORIGIN_RE.test(frontendOrigin)) {
    throw new Error('FRONTEND_ORIGIN must be one origin like https://main.xxxx.amplifyapp.com');
  }

  // Optional cap on concurrent pipeline runs. Leave unset on new accounts (see README).
  const rc = optional('PIPELINE_RESERVED_CONCURRENCY');
  const pipelineReservedConcurrency = rc === undefined ? undefined : Number(rc);
  if (
    pipelineReservedConcurrency !== undefined &&
    !(Number.isInteger(pipelineReservedConcurrency) && pipelineReservedConcurrency > 0)
  ) {
    throw new Error('PIPELINE_RESERVED_CONCURRENCY must be a positive whole number');
  }

  const vapidPublicKey = optional('VAPID_PUBLIC_KEY');
  if (vapidPublicKey !== undefined && !VAPID_PUBLIC_KEY_RE.test(vapidPublicKey)) {
    throw new Error('VAPID_PUBLIC_KEY must be the 87-character base64url public key');
  }

  return {
    stage,
    region,
    account: optional('CDK_DEFAULT_ACCOUNT'),
    sesSenderEmail: required('SES_SENDER_EMAIL'),
    sesSenderDomain: optional('SES_SENDER_DOMAIN'),
    cdnMode,
    budgetAlertEmail: required('BUDGET_ALERT_EMAIL'),
    frontendOrigin,
    bedrockModelId,
    bedrockRegion,
    // SES sandbox only: verified demo recipient addresses, comma-separated.
    sesSandboxRecipients: (optional('SES_SANDBOX_RECIPIENTS') ?? '')
      .split(',')
      .map((e) => e.trim())
      .filter(Boolean),
    pipelineReservedConcurrency,
    amplifyBranch: optional('AMPLIFY_BRANCH') ?? 'main',
    vapidPublicKey,
  };
}

/** Stack name for a stage, e.g. WishTree-dev. */
export const stackName = (stage: string) => `WishTree-${stage}`;

/**
 * Bedrock model ids with a geography prefix (in., apac., us., eu., global. ...) are cross-region
 * inference profiles. A profile can route the call to another region in its geography, so the
 * pipeline needs the profile plus the underlying model in any region.
 */
export function bedrockModelArns(
  partition: string,
  account: string,
  region: string,
  modelId: string,
): string[] {
  const model = inferenceProfileModel(modelId);
  if (!model) return [`arn:${partition}:bedrock:${region}::foundation-model/${modelId}`];
  return [
    `arn:${partition}:bedrock:${region}:${account}:inference-profile/${modelId}`,
    `arn:${partition}:bedrock:*::foundation-model/${model}`,
  ];
}

/** The model behind a cross-region inference profile id, or undefined for a plain model id. */
export function inferenceProfileModel(modelId: string): string | undefined {
  return /^(?:us|eu|apac|in|jp|au|ca|us-gov|global)\.(.+)$/.exec(modelId)?.[1];
}
