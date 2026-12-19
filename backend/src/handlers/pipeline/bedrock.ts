import { ConverseCommand, type ContentBlock } from '@aws-sdk/client-bedrock-runtime';
import type {
  BedrockLikeClient,
  ExtractWishInput,
  ExtractedWishData,
  Logger,
  PiiCategory,
  WishLanguage,
} from './types.js';

export interface CreateBedrockExtractorOptions {
  client: BedrockLikeClient;
  modelId: string;
  region: string;
  logger: Logger;
  sleep?: (ms: number) => Promise<void>;
  maxAttempts?: number;
}

const DEFAULT_MAX_ATTEMPTS = 3;
const BASE_BACKOFF_MS = 250;
const MAX_WISH_TEXT_LENGTH = 2000;
const MAX_GIFT_IDEA_LENGTH = 200;
const MAX_CHILD_AGE = 18;
const MAX_GIFT_PRICE_INR = 1_000_000;

const VALID_LANGUAGES: ReadonlySet<WishLanguage> = new Set([
  'en',
  'hi',
  'hinglish',
  'mixed',
  'other',
]);

const VALID_PII_CATEGORIES: ReadonlySet<PiiCategory> = new Set([
  'child_name',
  'parent_name',
  'school',
  'address',
  'phone',
  'email',
  'other',
]);

const RETRYABLE_ERROR_NAMES: ReadonlySet<string> = new Set([
  'ThrottlingException',
  'ServiceUnavailableException',
  'ModelTimeoutException',
  'InternalServerException',
]);

const NON_RETRYABLE_ERROR_NAMES: ReadonlySet<string> = new Set([
  'ValidationException',
  'AccessDeniedException',
]);

const RETRYABLE_HTTP_STATUS_CODES: ReadonlySet<number> = new Set([429, 500, 503]);

export const SYSTEM_PROMPT = [
  'You are a careful, privacy-preserving wish letter transcriber and extractor for a children charity in India.',
  'Read handwritten wish letters in Hindi (Devanagari script), Hinglish (Romanized Hindi), English, or mixed scripts.',
  'Transcribe and summarize the child wish faithfully while removing ALL personally identifiable information (PII).',
  'You MUST redact: child names, parent/guardian/sibling/teacher names, school names, home or street addresses, landmarks identifying a residence, phone numbers, email addresses, and social media handles.',
  'Rewrite the wish text so it reads naturally and warmly for prospective donors without awkward placeholders or leaked private details.',
  'Preserve Hindi wish text in Devanagari when the letter is written in Hindi, or English when written in English.',
  'Return strictly valid JSON matching the requested schema, with no markdown fences, no commentary, and no extra text.',
].join(' ');

export const USER_PROMPT = [
  'Analyze the attached handwritten child wish letter image and return a single strict JSON object with these exact keys:',
  '- "wishText": string (1 to 2000 chars; natural donor-safe wish text with ALL PII removed)',
  '- "childAge": integer 0 to 18, or null if not mentioned or unclear',
  '- "giftIdea": string (1 to 200 chars, concise gift item with no PII), or null if unclear',
  '- "giftPrice": number in INR (0 to 1000000, rough estimated retail price in India), or null if unclear',
  '- "language": one of "en", "hi", "hinglish", "mixed", "other"',
  '- "detectedPiiCategories": array containing zero or more of "child_name", "parent_name", "school", "address", "phone", "email", "other"',
  'Output raw JSON only.',
].join('\n');

const defaultSleep = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

function stripMarkdownFences(text: string): string {
  const trimmed = text.trim();
  const fenceMatch = /^```(?:json)?\s*\r?\n?([\s\S]*?)\r?\n?```$/i.exec(trimmed);
  if (fenceMatch && fenceMatch[1] !== undefined) {
    return fenceMatch[1].trim();
  }
  return trimmed;
}

function parseJsonObject(rawText: string): Record<string, unknown> {
  const stripped = stripMarkdownFences(rawText);
  if (!stripped) {
    throw new Error('Bedrock response was not valid JSON');
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(stripped);
  } catch {
    const firstBrace = stripped.indexOf('{');
    const lastBrace = stripped.lastIndexOf('}');
    if (firstBrace === -1 || lastBrace <= firstBrace) {
      throw new Error('Bedrock response was not valid JSON');
    }
    try {
      parsed = JSON.parse(stripped.slice(firstBrace, lastBrace + 1));
    } catch {
      throw new Error('Bedrock response was not valid JSON');
    }
  }

  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error('Bedrock response was not valid JSON');
  }

  return parsed as Record<string, unknown>;
}

function normalizeLanguage(value: unknown): WishLanguage {
  if (typeof value !== 'string') {
    return 'other';
  }
  const normalized = value.trim().toLowerCase();
  if (VALID_LANGUAGES.has(normalized as WishLanguage)) {
    return normalized as WishLanguage;
  }
  return 'other';
}

function normalizePiiCategories(value: unknown): PiiCategory[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const seen = new Set<PiiCategory>();
  for (const item of value) {
    if (typeof item !== 'string') {
      continue;
    }
    const normalized = item.trim().toLowerCase();
    if (!normalized) {
      continue;
    }
    const category: PiiCategory = VALID_PII_CATEGORIES.has(normalized as PiiCategory)
      ? (normalized as PiiCategory)
      : 'other';
    seen.add(category);
  }
  return Array.from(seen);
}

export function parseExtractedWishJson(rawText: string): ExtractedWishData {
  const obj = parseJsonObject(rawText);

  if (typeof obj.wishText !== 'string') {
    throw new Error('Bedrock response missing valid wishText');
  }
  const trimmedWishText = obj.wishText.trim();
  if (!trimmedWishText) {
    throw new Error('Bedrock response missing valid wishText');
  }
  const wishText =
    trimmedWishText.length > MAX_WISH_TEXT_LENGTH
      ? trimmedWishText.slice(0, MAX_WISH_TEXT_LENGTH).trim()
      : trimmedWishText;
  if (!wishText) {
    throw new Error('Bedrock response missing valid wishText');
  }

  const result: ExtractedWishData = {
    wishText,
    language: normalizeLanguage(obj.language),
    detectedPiiCategories: normalizePiiCategories(obj.detectedPiiCategories),
  };

  if (
    typeof obj.childAge === 'number' &&
    Number.isFinite(obj.childAge) &&
    Number.isInteger(obj.childAge) &&
    obj.childAge >= 0 &&
    obj.childAge <= MAX_CHILD_AGE
  ) {
    result.childAge = obj.childAge;
  }

  if (typeof obj.giftIdea === 'string') {
    const trimmedGiftIdea = obj.giftIdea.trim();
    if (trimmedGiftIdea) {
      const boundedGiftIdea =
        trimmedGiftIdea.length > MAX_GIFT_IDEA_LENGTH
          ? trimmedGiftIdea.slice(0, MAX_GIFT_IDEA_LENGTH).trim()
          : trimmedGiftIdea;
      if (boundedGiftIdea) {
        result.giftIdea = boundedGiftIdea;
      }
    }
  }

  if (
    typeof obj.giftPrice === 'number' &&
    Number.isFinite(obj.giftPrice) &&
    obj.giftPrice >= 0 &&
    obj.giftPrice <= MAX_GIFT_PRICE_INR
  ) {
    result.giftPrice = obj.giftPrice;
  }

  return result;
}

interface ErrorMetadataLike {
  name?: unknown;
  code?: unknown;
  Code?: unknown;
  $metadata?: {
    httpStatusCode?: unknown;
  };
  $retryable?: {
    throttling?: unknown;
  };
}

function getErrorDetails(err: unknown): {
  name: string;
  code?: string;
  httpStatusCode?: number;
  throttling?: boolean;
} {
  if (typeof err !== 'object' || err === null) {
    return { name: 'UnknownError' };
  }
  const candidate = err as ErrorMetadataLike;
  const name = typeof candidate.name === 'string' && candidate.name ? candidate.name : 'Error';
  const rawCode =
    typeof candidate.code === 'string'
      ? candidate.code
      : typeof candidate.Code === 'string'
        ? candidate.Code
        : undefined;
  const httpStatusCode =
    typeof candidate.$metadata?.httpStatusCode === 'number'
      ? candidate.$metadata.httpStatusCode
      : undefined;
  const throttling = candidate.$retryable?.throttling === true;
  return {
    name,
    ...(rawCode !== undefined ? { code: rawCode } : {}),
    ...(httpStatusCode !== undefined ? { httpStatusCode } : {}),
    ...(throttling ? { throttling: true } : {}),
  };
}

function isTransientBedrockError(err: unknown): boolean {
  const details = getErrorDetails(err);
  if (NON_RETRYABLE_ERROR_NAMES.has(details.name)) {
    return false;
  }
  if (details.code !== undefined && NON_RETRYABLE_ERROR_NAMES.has(details.code)) {
    return false;
  }
  if (RETRYABLE_ERROR_NAMES.has(details.name)) {
    return true;
  }
  if (details.code !== undefined && RETRYABLE_ERROR_NAMES.has(details.code)) {
    return true;
  }
  if (
    details.httpStatusCode !== undefined &&
    RETRYABLE_HTTP_STATUS_CODES.has(details.httpStatusCode)
  ) {
    return true;
  }
  return details.throttling === true;
}

function extractTextFromContentBlocks(blocks: readonly ContentBlock[] | undefined): string {
  if (!blocks || blocks.length === 0) {
    return '';
  }
  const parts: string[] = [];
  for (const block of blocks) {
    if (typeof block.text === 'string' && block.text.length > 0) {
      parts.push(block.text);
    }
  }
  return parts.join('\n');
}

export function createBedrockExtractor(
  options: CreateBedrockExtractorOptions,
): (input: ExtractWishInput) => Promise<ExtractedWishData> {
  const { client, modelId, region, logger } = options;
  const sleep = options.sleep ?? defaultSleep;
  const maxAttempts = Math.max(1, Math.floor(options.maxAttempts ?? DEFAULT_MAX_ATTEMPTS));

  return async (input: ExtractWishInput): Promise<ExtractedWishData> => {
    const format = input.contentType === 'image/png' ? 'png' : 'jpeg';

    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      try {
        const command = new ConverseCommand({
          modelId,
          messages: [
            {
              role: 'user',
              content: [
                {
                  image: {
                    format,
                    source: {
                      bytes: input.imageBytes,
                    },
                  },
                },
                {
                  text: USER_PROMPT,
                },
              ],
            },
          ],
          system: [{ text: SYSTEM_PROMPT }],
          inferenceConfig: {
            maxTokens: 1024,
            temperature: 0,
          },
        });

        const response = await client.send(command);
        const rawText = extractTextFromContentBlocks(response.output?.message?.content);
        const extracted = parseExtractedWishJson(rawText);

        logger.info('bedrock extraction succeeded', {
          modelId,
          region,
          attempt,
          language: extracted.language,
          detectedPiiCategories: extracted.detectedPiiCategories,
          wishTextLength: extracted.wishText.length,
        });

        return extracted;
      } catch (err: unknown) {
        const details = getErrorDetails(err);
        const transient = isTransientBedrockError(err);
        const willRetry = transient && attempt < maxAttempts;

        logger.warn('bedrock extraction attempt failed', {
          modelId,
          region,
          attempt,
          willRetry,
          errorName: details.name,
          ...(details.code !== undefined ? { errorCode: details.code } : {}),
          ...(details.httpStatusCode !== undefined
            ? { httpStatusCode: details.httpStatusCode }
            : {}),
        });

        if (!willRetry) {
          throw err instanceof Error
            ? err
            : new Error(`Bedrock extraction failed: ${details.name}`);
        }

        const backoffMs = BASE_BACKOFF_MS * 2 ** (attempt - 1);
        const jitterMs = Math.floor(Math.random() * BASE_BACKOFF_MS);
        await sleep(backoffMs + jitterMs);
      }
    }

    throw new Error('Bedrock extraction exhausted attempts');
  };
}
