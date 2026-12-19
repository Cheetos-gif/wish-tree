import { GetObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3';
import { GetCommand, PutCommand } from '@aws-sdk/lib-dynamodb';
import type { NGO, Wish } from '@wish-tree/shared';
import type {
  CreateWishInput,
  CreateWishResult,
  DynamoDocLikeClient,
  Logger,
  PipelineConfig,
  PutRedactedImageInput,
  S3LikeClient,
} from './types';

const DEFAULT_CACHE_CONTROL = 'public, max-age=31536000, immutable';

export function normalizeCity(city: string): string {
  const trimmed = city.trim();
  if (trimmed.length === 0) {
    return '';
  }

  return trimmed
    .split(/\s+/)
    .map((word) => {
      const codePoints = Array.from(word.toLowerCase());
      const first = codePoints[0];
      if (first === undefined) {
        return '';
      }
      return first.toUpperCase() + codePoints.slice(1).join('');
    })
    .join(' ');
}

function readOptionalEnv(
  env: Record<string, string | undefined>,
  name: string,
): string | undefined {
  const value = env[name]?.trim();
  return value && value.length > 0 ? value : undefined;
}

export function loadConfig(env: Record<string, string | undefined> = process.env): PipelineConfig {
  const wishesTable = readOptionalEnv(env, 'WISHES_TABLE');
  const ngosTable = readOptionalEnv(env, 'NGOS_TABLE');
  const donorsTable = readOptionalEnv(env, 'DONORS_TABLE');
  const lettersBucket = readOptionalEnv(env, 'LETTERS_BUCKET');
  const redactedBucket = readOptionalEnv(env, 'REDACTED_BUCKET');
  const cdnUrlRaw = readOptionalEnv(env, 'CDN_URL');
  const bedrockModelId = readOptionalEnv(env, 'BEDROCK_MODEL_ID');
  const awsRegion = readOptionalEnv(env, 'AWS_REGION');
  const bedrockRegion = readOptionalEnv(env, 'BEDROCK_REGION') ?? awsRegion;
  // The Go worker can only send when the VAPID key is set, so queue nothing without it.
  const pushQueueUrl = readOptionalEnv(env, 'VAPID_PUBLIC_KEY')
    ? readOptionalEnv(env, 'PUSH_QUEUE_URL')
    : undefined;
  const geminiApiKeyParam = readOptionalEnv(env, 'GEMINI_API_KEY_PARAM');
  const geminiModelId = readOptionalEnv(env, 'GEMINI_MODEL_ID');

  const missing: string[] = [];
  if (!wishesTable) missing.push('WISHES_TABLE');
  if (!ngosTable) missing.push('NGOS_TABLE');
  if (!lettersBucket) missing.push('LETTERS_BUCKET');
  if (!redactedBucket) missing.push('REDACTED_BUCKET');
  if (!cdnUrlRaw) missing.push('CDN_URL');
  if (!bedrockModelId) missing.push('BEDROCK_MODEL_ID');
  if (!bedrockRegion) missing.push('BEDROCK_REGION');

  if (missing.length > 0) {
    throw new Error(`Missing required environment variable(s): ${missing.join(', ')}`);
  }

  return {
    wishesTable: wishesTable!,
    ngosTable: ngosTable!,
    ...(donorsTable !== undefined ? { donorsTable } : {}),
    lettersBucket: lettersBucket!,
    redactedBucket: redactedBucket!,
    cdnUrl: cdnUrlRaw!.replace(/\/+$/, ''),
    bedrockModelId: bedrockModelId!,
    bedrockRegion: bedrockRegion!,
    ...(awsRegion !== undefined ? { awsRegion } : {}),
    ...(pushQueueUrl !== undefined ? { pushQueueUrl } : {}),
    ...(geminiApiKeyParam !== undefined ? { geminiApiKeyParam } : {}),
    ...(geminiModelId !== undefined ? { geminiModelId } : {}),
  };
}

export interface CreateStorageOptions {
  s3Client: S3LikeClient;
  dynamoDocClient: DynamoDocLikeClient;
  config: PipelineConfig;
  logger: Logger;
}

export interface StorageService {
  getLetterObject: (bucket: string, key: string) => Promise<Buffer>;
  putRedactedObject: (input: PutRedactedImageInput) => Promise<void>;
  getNgo: (ngoId: string) => Promise<NGO | null>;
  putWishIfAbsent: (input: CreateWishInput) => Promise<CreateWishResult>;
}

interface ByteArrayTransformable {
  transformToByteArray: () => Promise<Uint8Array>;
}

function hasTransformToByteArray(body: unknown): body is ByteArrayTransformable {
  return (
    typeof body === 'object' &&
    body !== null &&
    'transformToByteArray' in body &&
    typeof (body as ByteArrayTransformable).transformToByteArray === 'function'
  );
}

function isAsyncIterable(body: unknown): body is AsyncIterable<unknown> {
  return (
    typeof body === 'object' &&
    body !== null &&
    Symbol.asyncIterator in body &&
    typeof (body as Record<symbol, unknown>)[Symbol.asyncIterator] === 'function'
  );
}

async function bodyToBuffer(body: unknown, key: string): Promise<Buffer> {
  if (body === undefined || body === null) {
    throw new Error(`S3 object body is empty for key: ${key}`);
  }

  let buffer: Buffer;
  if (hasTransformToByteArray(body)) {
    const bytes = await body.transformToByteArray();
    buffer = Buffer.from(bytes);
  } else if (body instanceof Uint8Array) {
    buffer = Buffer.from(body);
  } else if (isAsyncIterable(body)) {
    const chunks: Buffer[] = [];
    for await (const chunk of body) {
      if (chunk instanceof Uint8Array) {
        chunks.push(Buffer.from(chunk));
      } else if (typeof chunk === 'string') {
        chunks.push(Buffer.from(chunk));
      } else {
        throw new Error(`Unsupported S3 stream chunk type for key: ${key}`);
      }
    }
    buffer = Buffer.concat(chunks);
  } else {
    throw new Error(`Unsupported S3 body type for key: ${key}`);
  }

  if (buffer.length === 0) {
    throw new Error(`S3 object body is empty for key: ${key}`);
  }

  return buffer;
}

function isConditionalCheckFailed(err: unknown): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    'name' in err &&
    (err as { name?: unknown }).name === 'ConditionalCheckFailedException'
  );
}

export function createStorage(options: CreateStorageOptions): StorageService {
  const { s3Client, dynamoDocClient, config, logger } = options;

  return {
    async getLetterObject(bucket: string, key: string): Promise<Buffer> {
      const output = await s3Client.send(
        new GetObjectCommand({
          Bucket: bucket,
          Key: key,
        }),
      );
      const body = 'Body' in output ? output.Body : undefined;
      return bodyToBuffer(body, key);
    },

    async putRedactedObject(input: PutRedactedImageInput): Promise<void> {
      await s3Client.send(
        new PutObjectCommand({
          Bucket: input.bucket,
          Key: input.key,
          Body: input.body,
          ContentType: input.contentType,
          CacheControl: input.cacheControl ?? DEFAULT_CACHE_CONTROL,
        }),
      );
    },

    async getNgo(ngoId: string): Promise<NGO | null> {
      const output = await dynamoDocClient.send(
        new GetCommand({
          TableName: config.ngosTable,
          Key: { ngoId },
        }),
      );
      const item = 'Item' in output ? output.Item : undefined;
      return item ? (item as NGO) : null;
    },

    async putWishIfAbsent(input: CreateWishInput): Promise<CreateWishResult> {
      const normalizedCity = normalizeCity(input.city) || 'Unknown';
      const item: Wish = {
        wishId: input.wishId,
        ngoId: input.ngoId,
        status: 'PendingReview',
        city: normalizedCity,
        wishText: input.extracted.wishText,
        originalImageKey: input.originalImageKey,
        redactedImageUrl: input.redactedImageUrl,
        createdAt: input.nowIso,
        updatedAt: input.nowIso,
        ...(input.extracted.childAge !== undefined ? { childAge: input.extracted.childAge } : {}),
        ...(input.extracted.giftIdea !== undefined ? { giftIdea: input.extracted.giftIdea } : {}),
        ...(input.extracted.giftPrice !== undefined
          ? { giftPrice: input.extracted.giftPrice }
          : {}),
      };

      try {
        await dynamoDocClient.send(
          new PutCommand({
            TableName: config.wishesTable,
            Item: item,
            ConditionExpression: 'attribute_not_exists(wishId)',
          }),
        );
        return { wishId: input.wishId, created: true };
      } catch (err) {
        if (isConditionalCheckFailed(err)) {
          logger.info('Wish already exists; skipping duplicate write', {
            wishId: input.wishId,
            ngoId: input.ngoId,
          });
          return { wishId: input.wishId, created: false };
        }
        throw err;
      }
    },
  };
}
