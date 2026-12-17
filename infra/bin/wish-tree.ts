import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { config } from 'dotenv';
import { App } from 'aws-cdk-lib';
import { WishTreeStack } from '../lib/wish-tree-stack';

// Load the repo-root .env (never committed).
config({ path: path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../.env') });

const required = (name: string): string => {
  const v = process.env[name];
  if (!v) throw new Error(`Missing env var ${name}. See .env.example`);
  return v;
};

// API Gateway and S3 CORS both allow exactly one origin.
const frontendOrigin = process.env.FRONTEND_ORIGIN ?? 'http://localhost:5173';
if (!/^https?:\/\/[^\s,*/]+$/.test(frontendOrigin)) {
  throw new Error('FRONTEND_ORIGIN must be one origin like https://main.xxxx.amplifyapp.com');
}

// SES sandbox only: verified demo recipient addresses, comma-separated.
const sesSandboxRecipients = (process.env.SES_SANDBOX_RECIPIENTS ?? '')
  .split(',')
  .map((e) => e.trim())
  .filter(Boolean);

// Optional cap on concurrent pipeline runs. Leave unset on new accounts (see README).
const pipelineReservedConcurrency = process.env.PIPELINE_RESERVED_CONCURRENCY
  ? Number(process.env.PIPELINE_RESERVED_CONCURRENCY)
  : undefined;
if (
  pipelineReservedConcurrency !== undefined &&
  !(Number.isInteger(pipelineReservedConcurrency) && pipelineReservedConcurrency > 0)
) {
  throw new Error('PIPELINE_RESERVED_CONCURRENCY must be a positive whole number');
}

const app = new App();
new WishTreeStack(app, 'WishTreeStack', {
  env: { account: process.env.CDK_DEFAULT_ACCOUNT, region: 'ap-south-1' },
  sesSenderEmail: required('SES_SENDER_EMAIL'),
  budgetAlertEmail: required('BUDGET_ALERT_EMAIL'),
  frontendOrigin,
  bedrockModelId: required('BEDROCK_MODEL_ID'),
  bedrockRegion: required('BEDROCK_REGION'),
  sesSandboxRecipients,
  pipelineReservedConcurrency,
});
