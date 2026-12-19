import { GetParameterCommand } from '@aws-sdk/client-ssm';
import type { Logger, SsmLikeClient } from './types.js';

export interface CreateSecretParamLoaderOptions {
  client: SsmLikeClient;
  /** SSM parameter name, for example /wish-tree/dev/gemini-api-key. */
  parameterName: string;
  logger: Logger;
  /** How long a found or missing parameter is remembered in a warm Lambda. */
  ttlMs?: number;
  now?: () => number;
}

const DEFAULT_TTL_MS = 5 * 60_000;

/**
 * Reads a SecureString from SSM on first use and keeps it in memory for a few minutes. A
 * missing parameter means "off" and returns undefined, so creating or deleting the parameter
 * turns the feature on or off without a deploy. The value is never logged.
 */
export function createSecretParamLoader(
  options: CreateSecretParamLoaderOptions,
): () => Promise<string | undefined> {
  const { client, parameterName, logger } = options;
  const ttlMs = options.ttlMs ?? DEFAULT_TTL_MS;
  const now = options.now ?? Date.now;
  let cached: { value: string | undefined; expiresAt: number } | undefined;

  return async () => {
    if (cached && cached.expiresAt > now()) {
      return cached.value;
    }
    try {
      const out = await client.send(
        new GetParameterCommand({ Name: parameterName, WithDecryption: true }),
      );
      const raw = out.Parameter?.Value?.trim();
      const value = raw ? raw : undefined;
      cached = { value, expiresAt: now() + ttlMs };
      return value;
    } catch (err: unknown) {
      const errorName = err instanceof Error && err.name ? err.name : 'UnknownError';
      if (errorName === 'ParameterNotFound') {
        cached = { value: undefined, expiresAt: now() + ttlMs };
        return undefined;
      }
      // Not cached, so the next letter tries again.
      logger.warn('could not read secret parameter', { parameterName, errorName });
      return undefined;
    }
  };
}
