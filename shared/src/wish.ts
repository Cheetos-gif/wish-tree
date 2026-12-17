import type { WishStatus } from './status';

/** DynamoDB table: Wishes. GSI: status + city. */
export interface Wish {
  wishId: string;
  ngoId: string;
  status: WishStatus;
  city: string;
  /** Extracted wish text with names redacted (Bedrock). */
  wishText: string;
  childAge?: number;
  giftIdea?: string;
  /** Key of the original letter in the private bucket. */
  originalImageKey: string;
  /** CloudFront URL of the face-blurred image (Rekognition). Public. */
  redactedImageUrl?: string;
  /** Set when a donor claims the wish. */
  donorId?: string;
  thankYouNoteUrl?: string;
  /** ISO 8601 timestamps. */
  createdAt: string;
  updatedAt: string;
}
