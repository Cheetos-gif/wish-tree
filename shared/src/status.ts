export const WishStatus = {
  PendingReview: 'PendingReview',
  Open: 'Open',
  Claimed: 'Claimed',
  GiftReceived: 'GiftReceived',
  Delivered: 'Delivered',
  Rejected: 'Rejected',
} as const;

export type WishStatus = (typeof WishStatus)[keyof typeof WishStatus];

/** Allowed status moves. Anything else is rejected with 409. */
export const WISH_STATUS_TRANSITIONS: Readonly<Record<WishStatus, readonly WishStatus[]>> = {
  PendingReview: ['Open', 'Rejected'],
  Open: ['Claimed'],
  Claimed: ['GiftReceived'],
  GiftReceived: ['Delivered'],
  Delivered: [],
  Rejected: [],
};

export const isWishStatus = (value: unknown): value is WishStatus =>
  typeof value === 'string' && Object.prototype.hasOwnProperty.call(WishStatus, value);

export const canTransition = (from: WishStatus, to: WishStatus): boolean =>
  WISH_STATUS_TRANSITIONS[from].includes(to);
