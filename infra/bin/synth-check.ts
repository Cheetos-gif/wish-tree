/**
 * Synthesizes the stack with placeholder settings, without AWS credentials or a deploy.
 * Catches spec/Lambda mismatches, builds the Go binaries and runs cdk-nag (AwsSolutions)
 * on the template. Any unsuppressed cdk-nag error fails the check. Output goes to a temp dir.
 */
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { App, Validations } from 'aws-cdk-lib';
import { AwsSolutionsChecks } from 'cdk-nag';
import { WishTreeStack } from '../lib/wish-tree-stack';

const outdir = mkdtempSync(path.join(tmpdir(), 'wish-tree-synth-'));
// Same feature flags as `cdk synth` (cdk.json context).
const { context } = JSON.parse(
  readFileSync(path.join(import.meta.dirname, '..', 'cdk.json'), 'utf8'),
) as { context: Record<string, unknown> };
const app = new App({ outdir, context });
new WishTreeStack(app, 'WishTreeStack', {
  env: { account: '111111111111', region: 'ap-south-1' },
  sesSenderEmail: 'sender@example.com',
  budgetAlertEmail: 'budget@example.com',
  frontendOrigin: 'http://localhost:5173',
  bedrockModelId: 'placeholder-model',
  bedrockRegion: 'ap-south-1',
  sesSandboxRecipients: ['demo-donor@example.com'],
});
Validations.of(app).addPlugins(new AwsSolutionsChecks(app, { verbose: true }));

// cdk-nag runs as a validation plugin: synth throws if any finding is not acknowledged.
// Accepted findings and their reasons are in acceptNagFindings() in lib/wish-tree-stack.ts.
try {
  app.synth();
} catch (err) {
  console.error(err instanceof Error ? err.message : err);
  console.error('\ncdk-nag failed. Fix the findings above, or acknowledge them with a reason.');
  process.exit(1);
}
console.log(`Synth OK, cdk-nag clean: ${outdir}`);
