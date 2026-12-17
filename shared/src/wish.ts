import type { WishStatus } from './status';

/** DynamoDB table: Wishes. GSI `status-city-index`: partition `status`, sort `city`. */
export interface Wish {
  wishId: string;
  ngoId: string;
  status: WishStatus;
  city: string;
  /** Extracted wish text with names redacted (Bedrock). */
  wishText: string;
  childAge?: number;
  giftIdea?: string;
  /** Estimated gift price in INR. Used by the wish board price filter. */
  giftPrice?: number;
  /** Key of the original letter in the private bucket. Never returned by the API. */
  originalImageKey: string;
  /** CloudFront URL of the face-blurred image (Rekognition). Public. */
  redactedImageUrl?: string;
  /** Set when a donor claims the wish. Never returned publicly. */
  donorId?: string;
  /** CloudFront URL of the redacted thank-you note. Only sent to the donor. */
  thankYouNoteUrl?: string;
  /** ISO 8601 timestamps. */
  createdAt: string;
  updatedAt: string;
  claimedAt?: string;
  giftReceivedAt?: string;
  deliveredAt?: string;
  /** Why the NGO turned the letter down (status Rejected). */
  rejectReason?: string;
}
