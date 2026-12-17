/**
 * API contract types, generated from openapi/openapi.yaml.
 * Regenerate with `npm run gen:api`; never edit openapi.gen.ts by hand.
 */
import type { components, operations, paths } from './openapi.gen';
import type { WishStatus } from '../status';

export type { components, operations, paths };

type Schemas = components['schemas'];

export type ApiWishStatus = Schemas['WishStatus'];
export type PublicWishStatus = Schemas['PublicWishStatus'];
export type NgoStatusUpdate = Schemas['NgoStatusUpdate'];
export type Health = Schemas['Health'];
export type PublicWish = Schemas['PublicWish'];
export type NgoWish = Schemas['NgoWish'];
export type PageMeta = Schemas['PageMeta'];
export type WishPage = Schemas['WishPage'];
export type PublicWishResponse = Schemas['PublicWishResponse'];
export type NgoWishResponse = Schemas['NgoWishResponse'];
export type UploadUrlRequest = Schemas['UploadUrlRequest'];
export type UploadUrl = Schemas['UploadUrl'];
export type UploadUrlResponse = Schemas['UploadUrlResponse'];
export type DropOff = Schemas['DropOff'];
export type ClaimResult = Schemas['ClaimResult'];
export type ClaimWishResponse = Schemas['ClaimWishResponse'];
export type ReviewWishRequest = Schemas['ReviewWishRequest'];
export type UpdateStatusRequest = Schemas['UpdateStatusRequest'];
export type StatusResult = Schemas['StatusResult'];
export type UpdateStatusResponse = Schemas['UpdateStatusResponse'];
export type ErrorCode = Schemas['ErrorCode'];
export type FieldError = Schemas['FieldError'];
export type ApiError = Schemas['Error'];
export type DonorWish = Schemas['DonorWish'];
export type DonorWishPage = Schemas['DonorWishPage'];
export type NgoWishPage = Schemas['NgoWishPage'];
export type NgoProfile = Schemas['NgoProfile'];
export type NgoProfileInput = Schemas['NgoProfileInput'];
export type RejectReason = Schemas['RejectReason'];
export type UploadPurpose = Schemas['UploadPurpose'];
export type ListWishesQuery = NonNullable<operations['listWishes']['parameters']['query']>;

// Compile-time guard: the shared WishStatus values must match the spec enum exactly.
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
const wishStatusMatchesSpec: Same<WishStatus, ApiWishStatus> = true;
void wishStatusMatchesSpec;
