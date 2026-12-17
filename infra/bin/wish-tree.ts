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

const app = new App();
new WishTreeStack(app, 'WishTreeStack', {
  env: { account: process.env.CDK_DEFAULT_ACCOUNT, region: 'ap-south-1' },
  sesSenderEmail: required('SES_SENDER_EMAIL'),
  budgetAlertEmail: required('BUDGET_ALERT_EMAIL'),
  frontendOrigin: process.env.FRONTEND_ORIGIN ?? 'http://localhost:5173',
  bedrockModelId: required('BEDROCK_MODEL_ID'),
  bedrockRegion: required('BEDROCK_REGION'),
});
