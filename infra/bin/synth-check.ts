/**
 * Synthesizes the stack with placeholder settings, without AWS credentials or a deploy.
 * Catches spec/Lambda mismatches and builds the Go binaries. Output goes to a temp dir.
 */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { App } from 'aws-cdk-lib';
import { WishTreeStack } from '../lib/wish-tree-stack';

const outdir = mkdtempSync(path.join(tmpdir(), 'wish-tree-synth-'));
const app = new App({ outdir });
new WishTreeStack(app, 'WishTreeStack', {
  env: { account: '111111111111', region: 'ap-south-1' },
  sesSenderEmail: 'sender@example.com',
  budgetAlertEmail: 'budget@example.com',
  frontendOrigin: 'http://localhost:5173',
  bedrockModelId: 'placeholder-model',
  bedrockRegion: 'ap-south-1',
});
app.synth();
console.log(`Synth OK: ${outdir}`);
