/**
 * Synthesizes the stack with placeholder settings, without AWS credentials or a deploy.
 * Catches spec/Lambda mismatches, builds the Go binaries and runs cdk-nag (AwsSolutions)
 * on the template. Any unsuppressed cdk-nag error fails the check. Output goes to a temp dir.
 */
import { mkdtempSync, readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { App, Validations } from 'aws-cdk-lib';
import { AwsSolutionsChecks } from 'cdk-nag';
import { WishTreeStack } from '../lib/wish-tree-stack';
import { readConfig, stackName } from '../lib/config';

const outdir = mkdtempSync(path.join(tmpdir(), 'wish-tree-synth-'));
// Same feature flags as `cdk synth` (cdk.json context).
const { context } = JSON.parse(
  readFileSync(path.join(import.meta.dirname, '..', 'cdk.json'), 'utf8'),
) as { context: Record<string, unknown> };
const app = new App({ outdir, context });
// Placeholder settings through the same parser as a real deploy. Two stages, so the check
// also proves two copies of the stack can share one account (no fixed resource names).
for (const [stage, modelId, cdnMode] of [
  ['dev', 'apac.anthropic.claude-placeholder-v1:0', 'cloudfront'],
  ['prod', 'anthropic.claude-placeholder-v1:0', 'cloudfront'],
  // The CloudFront-free image path, for accounts that cannot create a distribution yet.
  ['imgapi', 'anthropic.claude-placeholder-v1:0', 'api'],
] as const) {
  const { region, ...props } = readConfig({
    STAGE: stage,
    SES_SENDER_EMAIL: 'sender@example.com',
    BUDGET_ALERT_EMAIL: 'budget@example.com',
    BEDROCK_MODEL_ID: modelId,
    CDN_MODE: cdnMode,
    SES_SANDBOX_RECIPIENTS: 'demo-donor@example.com',
  });
  new WishTreeStack(app, stackName(stage), {
    env: { account: '111111111111', region },
    ...props,
  });
}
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
assertUniqueNames(path.join(outdir));
assertLocalTablesMatch(path.join(outdir));
console.log(`Synth OK, cdk-nag clean, local tables match: ${outdir}`);

/** Fails if two stacks would create a resource with the same fixed physical name. */
function assertUniqueNames(dir: string) {
  const nameProps = ['TableName', 'UserPoolName', 'Name', 'BudgetName'];
  const seen = new Map<string, string>();
  for (const file of readdirSync(dir).filter((f) => f.endsWith('.template.json'))) {
    const t = JSON.parse(readFileSync(path.join(dir, file), 'utf8')) as {
      Resources: Record<string, { Type: string; Properties?: Record<string, unknown> }>;
    };
    for (const r of Object.values(t.Resources)) {
      const props = { ...r.Properties, ...(r.Properties?.Budget as object | undefined) };
      for (const k of nameProps) {
        const v = (props as Record<string, unknown>)[k];
        if (typeof v !== 'string') continue;
        const key = `${r.Type}:${v}`;
        if (seen.has(key)) {
          console.error(`${r.Type} name "${v}" is used by ${seen.get(key)} and ${file}`);
          process.exit(1);
        }
        seen.set(key, file);
      }
    }
  }
}

interface KeyElement {
  AttributeName: string;
  KeyType: string;
}
interface TableShape {
  BillingMode?: string;
  AttributeDefinitions?: { AttributeName: string; AttributeType: string }[];
  KeySchema?: KeyElement[];
  GlobalSecondaryIndexes?: {
    IndexName: string;
    KeySchema: KeyElement[];
    Projection: { ProjectionType?: string; NonKeyAttributes?: string[] };
  }[];
  LocalSecondaryIndexes?: unknown[];
}

/** Table keys, billing and index projections, without names and in a fixed order. */
function canonicalTable(t: TableShape): string {
  const byName = (a: { AttributeName: string }, b: { AttributeName: string }) =>
    a.AttributeName.localeCompare(b.AttributeName);
  const keys = (k: KeyElement[] = []) => [...k].sort((a, b) => a.KeyType.localeCompare(b.KeyType));
  return JSON.stringify({
    billing: t.BillingMode ?? 'PROVISIONED',
    attributes: [...(t.AttributeDefinitions ?? [])].sort(byName),
    key: keys(t.KeySchema),
    lsi: t.LocalSecondaryIndexes?.length ?? 0,
    gsi: [...(t.GlobalSecondaryIndexes ?? [])]
      .map((g) => ({
        key: keys(g.KeySchema),
        projection: g.Projection.ProjectionType ?? 'ALL',
        include: [...(g.Projection.NonKeyAttributes ?? [])].sort(),
      }))
      .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))),
  });
}

/**
 * Fails if docker/local/dynamodb.json (the local DynamoDB tables) differs from the synthesized
 * production tables in keys, attribute types, billing or index projections. Physical names and
 * ordering are ignored.
 */
function assertLocalTablesMatch(dir: string) {
  const localFile = path.join(import.meta.dirname, '..', '..', 'docker', 'local', 'dynamodb.json');
  const local = (JSON.parse(readFileSync(localFile, 'utf8')) as { tables: TableShape[] }).tables
    .map(canonicalTable)
    .sort();
  for (const file of readdirSync(dir).filter((f) => f.endsWith('.template.json'))) {
    const t = JSON.parse(readFileSync(path.join(dir, file), 'utf8')) as {
      Resources: Record<string, { Type: string; Properties?: TableShape }>;
    };
    const synthesized = Object.values(t.Resources)
      .filter((r) => r.Type === 'AWS::DynamoDB::Table')
      .map((r) => canonicalTable(r.Properties ?? {}))
      .sort();
    if (JSON.stringify(synthesized) !== JSON.stringify(local)) {
      console.error(`docker/local/dynamodb.json does not match the tables in ${file}.`);
      console.error(`Synthesized:\n${synthesized.join('\n')}\nLocal:\n${local.join('\n')}`);
      process.exit(1);
    }
  }
}
