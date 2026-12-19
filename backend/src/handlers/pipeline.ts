import { BedrockRuntimeClient } from '@aws-sdk/client-bedrock-runtime';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { RekognitionClient } from '@aws-sdk/client-rekognition';
import { S3Client } from '@aws-sdk/client-s3';
import { SendMessageCommand, SQSClient } from '@aws-sdk/client-sqs';
import { SSMClient } from '@aws-sdk/client-ssm';
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import type { Callback, Context, S3Event, S3EventRecord, S3Handler } from 'aws-lambda';
import { createBedrockExtractor } from './pipeline/bedrock';
import {
  createGeminiExtractor,
  DEFAULT_GEMINI_MODEL_ID,
  withFallbackExtractor,
} from './pipeline/gemini';
import { deriveWishId, parseS3Key } from './pipeline/keys';
import { createLogger } from './pipeline/logger';
import { createImageRedactor } from './pipeline/redaction';
import { createSecretParamLoader } from './pipeline/secret-param';
import { createStorage, loadConfig, type StorageService } from './pipeline/storage';
import type {
  BedrockLikeClient,
  DynamoDocLikeClient,
  ExtractedWishData,
  Logger,
  PipelineConfig,
  PipelineDeps,
  PipelineServices,
  RekognitionLikeClient,
  S3LikeClient,
  SqsLikeClient,
  SsmLikeClient,
} from './pipeline/types';

function getSanitizedErrorDetails(err: unknown): { name: string; code?: string | number } {
  if (typeof err !== 'object' || err === null) {
    return { name: 'UnknownError' };
  }
  const candidate = err as { name?: unknown; code?: unknown; Code?: unknown };
  const name = typeof candidate.name === 'string' && candidate.name ? candidate.name : 'Error';
  const rawCode =
    typeof candidate.code === 'string' || typeof candidate.code === 'number'
      ? candidate.code
      : typeof candidate.Code === 'string' || typeof candidate.Code === 'number'
        ? candidate.Code
        : undefined;
  return {
    name,
    ...(rawCode !== undefined ? { code: rawCode } : {}),
  };
}

/**
 * Used when the AI cannot read a letter. The wish is still created in PendingReview with an
 * empty text, so NGO staff read the original and type it in. Nothing private is invented.
 */
const MANUAL_ENTRY: ExtractedWishData = {
  wishText: '',
  language: 'other',
  detectedPiiCategories: [],
};

export type AsyncS3Handler = (
  event: S3Event,
  context?: Context,
  callback?: Callback<void>,
) => Promise<void>;

export function createHandler(deps?: PipelineDeps): AsyncS3Handler {
  let cachedS3Client: S3LikeClient | undefined;
  let cachedBedrockClient: BedrockLikeClient | undefined;
  let cachedRekognitionClient: RekognitionLikeClient | undefined;
  let cachedDynamoDocClient: DynamoDocLikeClient | undefined;
  let cachedSqsClient: SqsLikeClient | undefined;
  let cachedSsmClient: SsmLikeClient | undefined;
  // Kept across invocations of a warm Lambda, so SSM is read at most every few minutes.
  const apiKeyLoaders = new Map<string, () => Promise<string | undefined>>();

  const getS3Client = (): S3LikeClient => {
    if (deps?.clients?.s3) {
      return deps.clients.s3;
    }
    if (!cachedS3Client) {
      cachedS3Client = new S3Client({});
    }
    return cachedS3Client;
  };

  const getBedrockClient = (config: PipelineConfig): BedrockLikeClient => {
    if (deps?.clients?.bedrock) {
      return deps.clients.bedrock;
    }
    if (!cachedBedrockClient) {
      cachedBedrockClient = new BedrockRuntimeClient({ region: config.bedrockRegion });
    }
    return cachedBedrockClient;
  };

  const getRekognitionClient = (): RekognitionLikeClient => {
    if (deps?.clients?.rekognition) {
      return deps.clients.rekognition;
    }
    if (!cachedRekognitionClient) {
      cachedRekognitionClient = new RekognitionClient({});
    }
    return cachedRekognitionClient;
  };

  const getDynamoDocClient = (): DynamoDocLikeClient => {
    if (deps?.clients?.dynamodbDoc) {
      return deps.clients.dynamodbDoc;
    }
    if (!cachedDynamoDocClient) {
      cachedDynamoDocClient = DynamoDBDocumentClient.from(new DynamoDBClient({}), {
        marshallOptions: { removeUndefinedValues: true },
      });
    }
    return cachedDynamoDocClient;
  };

  const getSqsClient = (): SqsLikeClient => {
    if (deps?.clients?.sqs) {
      return deps.clients.sqs;
    }
    if (!cachedSqsClient) {
      cachedSqsClient = new SQSClient({});
    }
    return cachedSqsClient;
  };

  const getSsmClient = (): SsmLikeClient => {
    if (deps?.clients?.ssm) {
      return deps.clients.ssm;
    }
    if (!cachedSsmClient) {
      cachedSsmClient = new SSMClient({});
    }
    return cachedSsmClient;
  };

  const getApiKeyLoader = (
    parameterName: string,
    logger: Logger,
  ): (() => Promise<string | undefined>) => {
    let loader = apiKeyLoaders.get(parameterName);
    if (!loader) {
      loader = createSecretParamLoader({ client: getSsmClient(), parameterName, logger });
      apiKeyLoaders.set(parameterName, loader);
    }
    return loader;
  };

  const buildServices = (config: PipelineConfig, logger: Logger): PipelineServices => {
    const overrides = deps?.services;
    let storageInstance: StorageService | undefined;
    const getStorage = (): StorageService => {
      if (!storageInstance) {
        storageInstance = createStorage({
          s3Client: getS3Client(),
          dynamoDocClient: getDynamoDocClient(),
          config,
          logger,
        });
      }
      return storageInstance;
    };

    const buildExtractor = (): PipelineServices['extractWish'] => {
      const bedrock = createBedrockExtractor({
        client: getBedrockClient(config),
        modelId: config.bedrockModelId,
        region: config.bedrockRegion,
        logger,
      });
      if (!config.geminiApiKeyParam) {
        return bedrock;
      }
      // Off until the key parameter exists, and read only after Bedrock fails (issue #36).
      // It sends the letter photo outside AWS, so keep it off for real children's data (#12).
      const gemini = createGeminiExtractor({
        fetch: deps?.fetch ?? ((url, init) => fetch(url, init)),
        getApiKey: getApiKeyLoader(config.geminiApiKeyParam, logger),
        modelId: config.geminiModelId ?? DEFAULT_GEMINI_MODEL_ID,
        logger,
      });
      return withFallbackExtractor(bedrock, gemini, logger);
    };

    const extractWish = overrides?.extractWish ?? buildExtractor();

    const redactImage =
      overrides?.redactImage ??
      createImageRedactor({
        client: getRekognitionClient(),
        logger,
      });

    return {
      extractWish,
      redactImage,
      getLetterObject:
        overrides?.getLetterObject ?? ((bucket, key) => getStorage().getLetterObject(bucket, key)),
      putRedactedObject:
        overrides?.putRedactedObject ?? ((input) => getStorage().putRedactedObject(input)),
      getNgo: overrides?.getNgo ?? ((ngoId) => getStorage().getNgo(ngoId)),
      putWishIfAbsent:
        overrides?.putWishIfAbsent ?? ((input) => getStorage().putWishIfAbsent(input)),
      // The event shape is wish.PushEvent in backend/internal/wish/push.go (ids only).
      notifyLetterReady:
        overrides?.notifyLetterReady ??
        (async ({ ngoId, wishId }) => {
          if (!config.pushQueueUrl) return;
          await getSqsClient().send(
            new SendMessageCommand({
              QueueUrl: config.pushQueueUrl,
              MessageBody: JSON.stringify({ kind: 'letterReady', ngoId, wishId }),
            }),
          );
        }),
    };
  };

  const processRecord = async (
    record: S3EventRecord,
    config: PipelineConfig,
    logger: Logger,
    getServices: () => PipelineServices,
  ): Promise<void> => {
    const rawKey = record.s3?.object?.key ?? '';
    const parsed = parseS3Key(rawKey);

    if (parsed.type === 'skip') {
      if (parsed.reason === 'demo_upload') {
        logger.info('Skipping demo upload key', {
          key: parsed.key,
          reason: parsed.reason,
        });
      } else {
        logger.warn('Skipping unsupported or invalid S3 key', {
          key: parsed.key,
          reason: parsed.reason,
        });
      }
      return;
    }

    const services = getServices();
    const sourceBucket = record.s3?.bucket?.name || config.lettersBucket;
    const imageBytes = await services.getLetterObject(sourceBucket, parsed.key);

    if (parsed.type === 'letter') {
      const [extracted, redaction, ngo] = await Promise.all([
        services
          .extractWish({
            imageBytes,
            contentType: parsed.contentType,
          })
          .catch((err: unknown): ExtractedWishData => {
            const details = getSanitizedErrorDetails(err);
            logger.warn('AI extraction failed; wish needs manual entry', {
              key: parsed.key,
              errorName: details.name,
              ...(details.code !== undefined ? { errorCode: details.code } : {}),
            });
            return MANUAL_ENTRY;
          }),
        services.redactImage({
          imageBytes,
          contentType: parsed.contentType,
        }),
        services.getNgo(parsed.ngoId),
      ]);

      await services.putRedactedObject({
        bucket: config.redactedBucket,
        key: parsed.redactedKey,
        body: redaction.buffer,
        contentType: redaction.contentType,
      });

      const wishId = deriveWishId(parsed.uploadId, parsed.ngoId);
      const city = ngo?.city ?? 'Unknown';
      const redactedImageUrl = `${config.cdnUrl}/${parsed.redactedKey}`;
      const nowIso = (deps?.now?.() ?? new Date()).toISOString();

      const result = await services.putWishIfAbsent({
        wishId,
        ngoId: parsed.ngoId,
        city,
        originalImageKey: parsed.key,
        redactedImageUrl,
        extracted,
        nowIso,
      });

      if (result.created) {
        await services
          .notifyLetterReady({ ngoId: parsed.ngoId, wishId: result.wishId })
          .catch((err: unknown) => {
            logger.warn('Could not queue the letter-ready notification', {
              wishId: result.wishId,
              errorName: getSanitizedErrorDetails(err).name,
            });
          });
      }

      logger.info('Processed wish letter', {
        wishId: result.wishId,
        ngoId: parsed.ngoId,
        created: result.created,
        facesBlurred: redaction.facesBlurred,
        language: extracted.language,
        detectedPiiCategories: extracted.detectedPiiCategories,
      });
      return;
    }

    const redaction = await services.redactImage({
      imageBytes,
      contentType: parsed.contentType,
    });

    await services.putRedactedObject({
      bucket: config.redactedBucket,
      key: parsed.redactedKey,
      body: redaction.buffer,
      contentType: redaction.contentType,
    });

    logger.info('Processed thank-you note', {
      wishId: parsed.wishId,
      ngoId: parsed.ngoId,
      facesBlurred: redaction.facesBlurred,
      redactedKey: parsed.redactedKey,
    });
  };

  return async (event): Promise<void> => {
    const logger = deps?.logger ?? createLogger();
    const config = deps?.config ?? loadConfig();
    let servicesInstance: PipelineServices | undefined;
    const getServices = (): PipelineServices => {
      if (!servicesInstance) {
        servicesInstance = buildServices(config, logger);
      }
      return servicesInstance;
    };

    const records = event.Records ?? [];
    const results = await Promise.allSettled(
      records.map((record) => processRecord(record, config, logger, getServices)),
    );

    let failedCount = 0;
    for (let i = 0; i < results.length; i += 1) {
      const result = results[i];
      if (result && result.status === 'rejected') {
        failedCount += 1;
        const rawKey = records[i]?.s3?.object?.key ?? '';
        const parsed = parseS3Key(rawKey);
        const errorDetails = getSanitizedErrorDetails(result.reason);
        logger.error('Failed to process S3 record', {
          recordIndex: i,
          key: parsed.key,
          errorName: errorDetails.name,
          ...(errorDetails.code !== undefined ? { errorCode: errorDetails.code } : {}),
        });
      }
    }

    if (failedCount > 0) {
      throw new Error(`Failed to process ${failedCount} of ${results.length} S3 record(s)`);
    }
  };
}

export const handler: S3Handler = createHandler();
