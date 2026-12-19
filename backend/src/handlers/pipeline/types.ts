import type { SendMessageCommand } from '@aws-sdk/client-sqs';
import type { GetParameterCommand, GetParameterCommandOutput } from '@aws-sdk/client-ssm';
import type { ConverseCommand, ConverseCommandOutput } from '@aws-sdk/client-bedrock-runtime';
import type { DetectFacesCommand, DetectFacesCommandOutput } from '@aws-sdk/client-rekognition';
import type {
  GetObjectCommand,
  GetObjectCommandOutput,
  PutObjectCommand,
  PutObjectCommandOutput,
} from '@aws-sdk/client-s3';
import type {
  GetCommand,
  GetCommandOutput,
  PutCommand,
  PutCommandOutput,
} from '@aws-sdk/lib-dynamodb';
import type { NGO } from '@wish-tree/shared';

export type ImageExtension = 'jpg' | 'jpeg' | 'png';
export type ImageContentType = 'image/jpeg' | 'image/png';

export interface ParsedLetterKey {
  type: 'letter';
  /** URL-decoded original key: letters/{ngoId}/{uploadId}.{ext} */
  key: string;
  ngoId: string;
  uploadId: string;
  ext: ImageExtension;
  contentType: ImageContentType;
  /** Redacted output key in REDACTED_BUCKET: wishes/{ngoId}/{uploadId}.{ext} */
  redactedKey: string;
}

export interface ParsedThankYouKey {
  type: 'thankYou';
  /** URL-decoded original key: thank-you/{ngoId}/{wishId}/{uploadId}.{ext} */
  key: string;
  ngoId: string;
  wishId: string;
  uploadId: string;
  ext: ImageExtension;
  contentType: ImageContentType;
  /** Redacted output key in REDACTED_BUCKET: thank-you/{wishId}/{uploadId}.{ext} */
  redactedKey: string;
}

export type SkipReason =
  | 'demo_upload'
  | 'malformed_key'
  | 'unsupported_prefix'
  | 'unsupported_extension'
  | 'invalid_identifier';

export interface ParsedSkipKey {
  type: 'skip';
  key: string;
  reason: SkipReason;
}

export type ParsedS3Key = ParsedLetterKey | ParsedThankYouKey | ParsedSkipKey;

export type WishLanguage = 'en' | 'hi' | 'hinglish' | 'mixed' | 'other';

export type PiiCategory =
  'child_name' | 'parent_name' | 'school' | 'address' | 'phone' | 'email' | 'other';

export interface ExtractedWishData {
  /** Clean, natural-sounding wish text with all PII removed (1..2000 chars). */
  wishText: string;
  /** Child's age in years (integer 0..18) if mentioned; omitted if absent/invalid. */
  childAge?: number;
  /** Concise gift description (1..200 chars, no PII) if mentioned/clear; omitted if absent. */
  giftIdea?: string;
  /** Rough estimated gift price in INR (0..1_000_000); omitted if absent/unclear. */
  giftPrice?: number;
  /** Detected script/language of the letter. */
  language: WishLanguage;
  /** Categories of PII found and redacted (categories only, never raw PII values). */
  detectedPiiCategories: PiiCategory[];
}

export interface RedactionResult {
  buffer: Buffer;
  contentType: ImageContentType;
  facesBlurred: number;
}

export interface PipelineConfig {
  /** DynamoDB Wishes table name (WISHES_TABLE). */
  wishesTable: string;
  /** DynamoDB NGOs table name (NGOS_TABLE). */
  ngosTable: string;
  /** Optional DynamoDB Donors table name (DONORS_TABLE). */
  donorsTable?: string;
  /** Private S3 bucket containing uploaded letters and thank-you notes (LETTERS_BUCKET). */
  lettersBucket: string;
  /** Public S3 bucket for redacted images (REDACTED_BUCKET). */
  redactedBucket: string;
  /** CloudFront distribution base URL without trailing slash (CDN_URL). */
  cdnUrl: string;
  /** Bedrock model ID (BEDROCK_MODEL_ID). */
  bedrockModelId: string;
  /** AWS region for Bedrock Runtime calls (BEDROCK_REGION, falling back to AWS_REGION). */
  bedrockRegion: string;
  /** Lambda runtime region (AWS_REGION), if set. */
  awsRegion?: string;
  /** Push notification queue (PUSH_QUEUE_URL), set only when push is on (VAPID_PUBLIC_KEY). */
  pushQueueUrl?: string;
  /**
   * SSM SecureString with the Gemini API key (GEMINI_API_KEY_PARAM). The Gemini fallback runs
   * only when Bedrock fails and this parameter exists. Unset: no fallback.
   */
  geminiApiKeyParam?: string;
  /** Gemini model for the fallback (GEMINI_MODEL_ID). Defaults to DEFAULT_GEMINI_MODEL_ID. */
  geminiModelId?: string;
}

export type LogLevel = 'info' | 'warn' | 'error';

export type LogMeta = Readonly<Record<string, unknown>>;

export interface Logger {
  info(message: string, meta?: LogMeta): void;
  warn(message: string, meta?: LogMeta): void;
  error(message: string, meta?: LogMeta): void;
}

export interface S3LikeClient {
  send(
    command: GetObjectCommand | PutObjectCommand,
  ): Promise<Partial<GetObjectCommandOutput> | Partial<PutObjectCommandOutput>>;
}

export interface BedrockLikeClient {
  send(command: ConverseCommand): Promise<Partial<ConverseCommandOutput>>;
}

export interface RekognitionLikeClient {
  send(command: DetectFacesCommand): Promise<Partial<DetectFacesCommandOutput>>;
}

export interface DynamoDocLikeClient {
  send(
    command: GetCommand | PutCommand,
  ): Promise<Partial<GetCommandOutput> | Partial<PutCommandOutput>>;
}

export interface ExtractWishInput {
  imageBytes: Uint8Array;
  contentType: ImageContentType;
}

export interface RedactImageInput {
  imageBytes: Buffer;
  contentType: ImageContentType;
}

export interface PutRedactedImageInput {
  bucket: string;
  key: string;
  body: Buffer;
  contentType: ImageContentType;
  cacheControl?: string;
}

export interface CreateWishInput {
  wishId: string;
  ngoId: string;
  city: string;
  originalImageKey: string;
  redactedImageUrl: string;
  extracted: ExtractedWishData;
  nowIso: string;
}

export interface CreateWishResult {
  wishId: string;
  /** false if attribute_not_exists(wishId) triggered an idempotent skip. */
  created: boolean;
}

export interface PipelineServices {
  extractWish: (input: ExtractWishInput) => Promise<ExtractedWishData>;
  redactImage: (input: RedactImageInput) => Promise<RedactionResult>;
  getLetterObject: (bucket: string, key: string) => Promise<Buffer>;
  putRedactedObject: (input: PutRedactedImageInput) => Promise<void>;
  getNgo: (ngoId: string) => Promise<NGO | null>;
  putWishIfAbsent: (input: CreateWishInput) => Promise<CreateWishResult>;
  /** Tells the NGO's staff a new letter is ready to review (Web Push, best effort). */
  notifyLetterReady: (input: { ngoId: string; wishId: string }) => Promise<void>;
}

export interface PipelineDeps {
  config?: PipelineConfig;
  logger?: Logger;
  now?: () => Date;
  services?: Partial<PipelineServices>;
  clients?: {
    s3?: S3LikeClient;
    bedrock?: BedrockLikeClient;
    rekognition?: RekognitionLikeClient;
    dynamodbDoc?: DynamoDocLikeClient;
    sqs?: SqsLikeClient;
    ssm?: SsmLikeClient;
  };
  /** HTTP client for the Gemini fallback. Defaults to the global fetch. */
  fetch?: FetchLike;
}

/** The part of `fetch` the Gemini fallback uses, so tests can pass a fake HTTP client. */
export type FetchLike = (
  url: string,
  init: {
    method: 'POST';
    headers: Record<string, string>;
    body: string;
    signal?: AbortSignal;
  },
) => Promise<{ ok: boolean; status: number; json: () => Promise<unknown> }>;

export interface SsmLikeClient {
  send(command: GetParameterCommand): Promise<Partial<GetParameterCommandOutput>>;
}

export interface SqsLikeClient {
  send: (command: SendMessageCommand) => Promise<unknown>;
}
