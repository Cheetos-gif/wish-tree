import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { GetParameterCommand } from '@aws-sdk/client-ssm';
import { createLogger } from '../logger';
import { createSecretParamLoader } from '../secret-param';
import type { SsmLikeClient } from '../types';
import { createCaptureSink } from './_helpers';

const VALUE = 'secret-value-NEVER-LOG';

function fakeSsm(answer: () => string | Error): { client: SsmLikeClient; names: string[] } {
  const names: string[] = [];
  const client: SsmLikeClient = {
    async send(command: GetParameterCommand) {
      names.push(String(command.input.Name));
      assert.equal(command.input.WithDecryption, true);
      const result = answer();
      if (result instanceof Error) throw result;
      return { Parameter: { Name: command.input.Name, Value: result } };
    },
  };
  return { client, names };
}

describe('createSecretParamLoader', () => {
  it('reads the SecureString with decryption once, then serves it from memory until the TTL', async () => {
    let clock = 0;
    const ssm = fakeSsm(() => VALUE);
    const capture = createCaptureSink();
    const load = createSecretParamLoader({
      client: ssm.client,
      parameterName: '/wish-tree/dev/gemini-api-key',
      logger: createLogger(capture.sink),
      ttlMs: 1000,
      now: () => clock,
    });
    assert.equal(await load(), VALUE);
    assert.equal(await load(), VALUE);
    assert.deepEqual(ssm.names, ['/wish-tree/dev/gemini-api-key']);
    clock = 1001;
    assert.equal(await load(), VALUE);
    assert.equal(ssm.names.length, 2);
    assert.ok(!capture.allLines.join('\n').includes(VALUE));
  });

  it('treats a missing parameter as off and remembers that', async () => {
    const notFound = Object.assign(new Error('not found'), { name: 'ParameterNotFound' });
    const ssm = fakeSsm(() => notFound);
    const load = createSecretParamLoader({
      client: ssm.client,
      parameterName: '/wish-tree/dev/gemini-api-key',
      logger: createLogger(createCaptureSink().sink),
    });
    assert.equal(await load(), undefined);
    assert.equal(await load(), undefined);
    assert.equal(ssm.names.length, 1);
  });

  it('returns undefined on other errors, logs only the error name, and tries again next time', async () => {
    const denied = Object.assign(new Error(`denied ${VALUE}`), { name: 'AccessDeniedException' });
    const ssm = fakeSsm(() => denied);
    const capture = createCaptureSink();
    const load = createSecretParamLoader({
      client: ssm.client,
      parameterName: '/wish-tree/dev/gemini-api-key',
      logger: createLogger(capture.sink),
    });
    assert.equal(await load(), undefined);
    assert.equal(await load(), undefined);
    assert.equal(ssm.names.length, 2);
    const logged = capture.allLines.join('\n');
    assert.ok(logged.includes('AccessDeniedException'));
    assert.ok(!logged.includes(VALUE));
  });
});
