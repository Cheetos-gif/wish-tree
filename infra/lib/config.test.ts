import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { bedrockModelArns, readConfig, stackName } from './config';
import { SPA_REWRITE_SOURCE, appSecurityHeaders, contentSecurityPolicy } from './security-headers';

const base = {
  SES_SENDER_EMAIL: 'sender@example.com',
  BUDGET_ALERT_EMAIL: 'budget@example.com',
  BEDROCK_MODEL_ID: 'anthropic.claude-3-haiku-20240307-v1:0',
};
const apac = 'apac.anthropic.m-v1:0';

describe('readConfig', () => {
  it('defaults to stage dev in ap-south-1, with Bedrock in the same region', () => {
    const c = readConfig(base);
    assert.equal(c.stage, 'dev');
    assert.equal(c.region, 'ap-south-1');
    assert.equal(c.bedrockRegion, 'ap-south-1');
    assert.equal(c.amplifyBranch, 'main');
    assert.equal(c.frontendOrigin, 'http://localhost:5173');
    assert.deepEqual(c.sesSandboxRecipients, []);
    assert.equal(stackName(c.stage), 'WishTree-dev');
  });

  it('takes the stage, regions and branch from the environment', () => {
    const c = readConfig({
      ...base,
      STAGE: 'prod',
      WISH_TREE_REGION: 'us-east-1',
      BEDROCK_REGION: 'us-west-2',
      AMPLIFY_BRANCH: 'release',
      SES_SANDBOX_RECIPIENTS: ' a@example.com, ,b@example.com ',
      PIPELINE_RESERVED_CONCURRENCY: '2',
    });
    assert.equal(c.stage, 'prod');
    assert.equal(c.region, 'us-east-1');
    assert.equal(c.bedrockRegion, 'us-west-2');
    assert.equal(c.amplifyBranch, 'release');
    assert.deepEqual(c.sesSandboxRecipients, ['a@example.com', 'b@example.com']);
    assert.equal(c.pipelineReservedConcurrency, 2);
  });

  it('ignores AWS_REGION so the CLI profile cannot move the stack', () => {
    assert.equal(readConfig({ ...base, AWS_REGION: 'eu-west-1' }).region, 'ap-south-1');
  });

  for (const [name, env, message] of [
    ['missing sender', { ...base, SES_SENDER_EMAIL: '' }, /SES_SENDER_EMAIL/],
    ['missing model', { ...base, BEDROCK_MODEL_ID: undefined }, /BEDROCK_MODEL_ID/],
    ['bad stage', { ...base, STAGE: 'Prod_1' }, /STAGE/],
    ['long stage', { ...base, STAGE: 'a'.repeat(13) }, /STAGE/],
    ['bad region', { ...base, WISH_TREE_REGION: 'mumbai' }, /WISH_TREE_REGION/],
    ['bad Bedrock region', { ...base, BEDROCK_REGION: 'us-east' }, /BEDROCK_REGION/],
    ['two origins', { ...base, FRONTEND_ORIGIN: 'https://a.com,https://b.com' }, /ORIGIN/],
    ['wildcard origin', { ...base, FRONTEND_ORIGIN: '*' }, /ORIGIN/],
    ['zero concurrency', { ...base, PIPELINE_RESERVED_CONCURRENCY: '0' }, /CONCURRENCY/],
    [
      'apac. profile in us-east-1',
      { ...base, BEDROCK_MODEL_ID: apac, WISH_TREE_REGION: 'us-east-1' },
      /apac\. inference profile.*us-east-1/,
    ],
    [
      'us. profile in eu-west-1',
      { ...base, BEDROCK_MODEL_ID: 'us.anthropic.m-v1:0', BEDROCK_REGION: 'eu-west-1' },
      /us\./,
    ],
    [
      'us. profile in GovCloud',
      { ...base, BEDROCK_MODEL_ID: 'us.anthropic.m-v1:0', BEDROCK_REGION: 'us-gov-west-1' },
      /us\./,
    ],
    ['eu. profile in ap-south-1', { ...base, BEDROCK_MODEL_ID: 'eu.anthropic.m-v1:0' }, /eu\./],
    ['jp. profile in ap-south-1', { ...base, BEDROCK_MODEL_ID: 'jp.anthropic.m-v1:0' }, /jp\./],
    [
      'a VAPID private key as the public key',
      { ...base, VAPID_PUBLIC_KEY: 'A'.repeat(43) },
      /VAPID/,
    ],
  ] as const) {
    it(`rejects ${name}`, () => {
      assert.throws(() => readConfig(env), message);
    });
  }

  for (const [name, env] of [
    ['apac. profile in the default region', { ...base, BEDROCK_MODEL_ID: apac }],
    [
      'apac. profile called from Asia Pacific for a US stack',
      {
        ...base,
        BEDROCK_MODEL_ID: apac,
        WISH_TREE_REGION: 'us-east-1',
        BEDROCK_REGION: 'ap-southeast-1',
      },
    ],
    [
      'us. profile in ca-central-1',
      { ...base, BEDROCK_MODEL_ID: 'us.anthropic.m-v1:0', BEDROCK_REGION: 'ca-central-1' },
    ],
    [
      'us-gov. profile in GovCloud',
      { ...base, BEDROCK_MODEL_ID: 'us-gov.anthropic.m-v1:0', BEDROCK_REGION: 'us-gov-west-1' },
    ],
    [
      'global. profile anywhere',
      { ...base, BEDROCK_MODEL_ID: 'global.anthropic.m-v1:0', BEDROCK_REGION: 'sa-east-1' },
    ],
    ['plain model id anywhere', { ...base, BEDROCK_REGION: 'eu-west-1' }],
    ['a VAPID public key', { ...base, VAPID_PUBLIC_KEY: 'B' + 'x'.repeat(86) }],
  ] as const) {
    it(`accepts ${name}`, () => {
      assert.doesNotThrow(() => readConfig(env));
    });
  }
});

describe('bedrockModelArns', () => {
  it('scopes a plain model id to one region', () => {
    assert.deepEqual(bedrockModelArns('aws', '123', 'ap-south-1', 'anthropic.m-v1:0'), [
      'arn:aws:bedrock:ap-south-1::foundation-model/anthropic.m-v1:0',
    ]);
  });

  it('allows the profile and its model in any region for an inference profile', () => {
    assert.deepEqual(bedrockModelArns('aws', '123', 'ap-south-1', 'apac.anthropic.m-v1:0'), [
      'arn:aws:bedrock:ap-south-1:123:inference-profile/apac.anthropic.m-v1:0',
      'arn:aws:bedrock:*::foundation-model/anthropic.m-v1:0',
    ]);
  });

  it('treats an India geographic profile as an inference profile', () => {
    assert.deepEqual(bedrockModelArns('aws', '123', 'ap-south-1', 'in.anthropic.m-v1:0'), [
      'arn:aws:bedrock:ap-south-1:123:inference-profile/in.anthropic.m-v1:0',
      'arn:aws:bedrock:*::foundation-model/anthropic.m-v1:0',
    ]);
  });
});

describe('security headers', () => {
  const origins = {
    apiOrigin: 'https://api.example.com',
    cognitoOrigin: 'https://cognito-idp.ap-south-1.amazonaws.com',
    cdnOrigin: 'https://cdn.example.net',
    lettersOrigin: 'https://letters.s3.ap-south-1.amazonaws.com',
  };

  it('allows no inline script or style and no other origins', () => {
    const csp = contentSecurityPolicy(origins);
    assert.match(csp, /script-src 'self';/);
    assert.match(csp, /style-src 'self';/);
    assert.doesNotMatch(csp, /unsafe-|\*/);
    assert.match(csp, /frame-ancestors 'none'/);
    assert.match(
      csp,
      /connect-src 'self' https:\/\/api\.example\.com https:\/\/cognito-idp\.ap-south-1\.amazonaws\.com https:\/\/cdn\.example\.net https:\/\/letters/,
    );
    assert.match(csp, /img-src 'self' blob: https:\/\/cdn\.example\.net https:\/\/letters/);
    assert.match(csp, /worker-src 'self';/);
    assert.match(csp, /manifest-src 'self';/);
  });

  it('never caches the service worker and serves the manifest as JSON', () => {
    const yaml = appSecurityHeaders(origins);
    assert.match(
      yaml,
      /- pattern: "sw\.js"\n {4}headers:\n {6}- key: "Cache-Control"\n {8}value: "no-cache"\n {6}- key: "Service-Worker-Allowed"\n {8}value: "\/"/,
    );
    assert.match(
      yaml,
      /- pattern: "\*\.webmanifest"\n {4}headers:\n {6}- key: "Content-Type"\n {8}value: "application\/manifest\+json"/,
    );
  });

  it('rewrites app routes to index.html but serves static files as they are', () => {
    const rewrites = new RegExp(SPA_REWRITE_SOURCE.slice(2, -2));
    for (const route of ['/', '/ngo/wishes/abc', '/wishes/w1/status', '/offline', '/a.unknown']) {
      assert.ok(rewrites.test(route), `${route} should get index.html`);
    }
    for (const file of [
      '/manifest.webmanifest',
      '/sw.js',
      '/favicon.ico',
      '/favicon.svg',
      '/icons/icon-512.png',
      '/assets/index-abc123.js',
    ]) {
      assert.ok(!rewrites.test(file), `${file} should be served as a file`);
    }
  });

  it('writes Amplify customHeaders YAML for every path', () => {
    const yaml = appSecurityHeaders(origins);
    assert.match(yaml, /^customHeaders:\n {2}- pattern: "\*\*"\n/);
    for (const h of ['Strict-Transport-Security', 'X-Content-Type-Options', 'Referrer-Policy']) {
      assert.match(yaml, new RegExp(`key: "${h}"`));
    }
  });
});
