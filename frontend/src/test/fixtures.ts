import type { DonorWish, NgoProfile, NgoWish, PublicWish, UploadUrl } from '@wish-tree/shared';
import { CDN } from './render';

const T = '2026-12-10T10:00:00Z';

export const openWish: PublicWish = {
  wishId: 'w1',
  status: 'Open',
  city: 'Siliguri',
  wishText: 'I like drawing birds. I would like colour pencils of my own.',
  childAge: 8,
  giftIdea: 'Set of 24 colour pencils',
  giftPrice: 300,
  redactedImageUrl: `${CDN}/wishes/w1.png`,
  createdAt: T,
  updatedAt: T,
};

export const secondWish: PublicWish = {
  ...openWish,
  wishId: 'w2',
  city: 'Kolkata',
  wishText: 'मुझे एक फुटबॉल चाहिए।',
  giftIdea: 'Football',
  giftPrice: 600,
  redactedImageUrl: `${CDN}/wishes/w2.png`,
};

export const pendingWish: NgoWish = {
  ...openWish,
  ngoId: 'ngo-1',
  status: 'PendingReview',
  city: 'Siliguri',
  originalLetterUrl:
    'https://letters-bucket.s3.ap-south-1.amazonaws.com/letters/ngo-1/u1.jpg?X-Amz-Signature=abc',
  claimed: false,
};

export const claimedNgoWish: NgoWish = {
  ...pendingWish,
  status: 'Claimed',
  city: 'Siliguri',
  originalLetterUrl: undefined,
  claimed: true,
  claimedAt: T,
};

export const donorWish: DonorWish = {
  ...openWish,
  status: 'Claimed',
  claimedAt: T,
};

export const profile: NgoProfile = {
  ngoId: 'ngo-1',
  name: 'Demo Shelter',
  city: 'Siliguri',
  address: '1 Sample Road, Siliguri',
};

export const uploadForm = (n: number): UploadUrl => ({
  uploadId: `u${n}`,
  uploadUrl: 'https://letters-bucket.s3.ap-south-1.amazonaws.com/',
  method: 'POST',
  fields: { key: `letters/ngo-1/u${n}.jpg`, policy: 'p', 'x-amz-signature': 's' },
  maxBytes: 10 * 1024 * 1024,
  expiresIn: 300,
});

export const page = <T>(data: T[]) => ({ data, meta: { hasNext: false } });

export const photo = (name: string, type = 'image/jpeg', size = 2000) => {
  const f = new File(['x'], name, { type });
  Object.defineProperty(f, 'size', { value: size });
  return f;
};
