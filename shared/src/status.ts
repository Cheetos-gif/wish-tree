export const WishStatus = {
  PendingReview: 'PendingReview',
  Open: 'Open',
  Claimed: 'Claimed',
  GiftReceived: 'GiftReceived',
  Delivered: 'Delivered',
} as const;

export type WishStatus = (typeof WishStatus)[keyof typeof WishStatus];
