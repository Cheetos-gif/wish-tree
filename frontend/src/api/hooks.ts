import {
  useInfiniteQuery,
  useMutation,
  useQueries,
  useQuery,
  useQueryClient,
  type QueryClient,
} from '@tanstack/react-query';
import type {
  ApiWishStatus,
  NgoProfileInput,
  NgoStatusUpdate,
  NgoWish,
  PageMeta,
  RejectReason,
  ReviewWishRequest,
} from '@wish-tree/shared';
import { useApi } from './ApiProvider';
import { ApiFailure, call } from './errors';

const PAGE_SIZE = 20;
/** The dashboard counts up to this many per status, then shows "50+". */
export const COUNT_CAP = 50;

export interface BoardFilters {
  city?: string;
  minPrice?: number;
  maxPrice?: number;
}

export const keys = {
  board: (f: BoardFilters) => ['wishes', 'board', f] as const,
  wish: (id: string) => ['wishes', 'one', id] as const,
  myWishes: ['me', 'wishes'] as const,
  myWish: (id: string) => ['me', 'wishes', id] as const,
  ngoWishes: (status: ApiWishStatus) => ['ngo', 'wishes', status] as const,
  ngoCount: (status: ApiWishStatus) => ['ngo', 'count', status] as const,
  ngoWish: (id: string) => ['ngo', 'wish', id] as const,
  profile: ['ngo', 'profile'] as const,
  pushConfig: ['push', 'config'] as const,
};

const nextCursor = (meta: PageMeta) => (meta.hasNext ? meta.nextCursor : undefined);

/* ---------- public and donor ---------- */

export function useWishBoard(filters: BoardFilters) {
  const api = useApi();
  return useInfiniteQuery({
    queryKey: keys.board(filters),
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam, signal }) =>
      call(
        api.GET('/wishes', {
          params: { query: { ...filters, status: 'Open', limit: PAGE_SIZE, cursor: pageParam } },
          signal,
        }),
      ),
    getNextPageParam: (last) => nextCursor(last.meta),
  });
}

export function useWish(wishId: string) {
  const api = useApi();
  return useQuery({
    queryKey: keys.wish(wishId),
    queryFn: ({ signal }) =>
      call(api.GET('/wishes/{wishId}', { params: { path: { wishId } }, signal })).then(
        (r) => r.data,
      ),
  });
}

export function useClaimWish(wishId: string) {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () =>
      call(api.POST('/wishes/{wishId}/claim', { params: { path: { wishId } } })).then(
        (r) => r.data,
      ),
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: ['wishes'] });
      void qc.invalidateQueries({ queryKey: keys.myWishes });
    },
  });
}

export function useMyWishes() {
  const api = useApi();
  return useInfiniteQuery({
    queryKey: keys.myWishes,
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam, signal }) =>
      call(
        api.GET('/me/wishes', {
          params: { query: { limit: PAGE_SIZE, cursor: pageParam } },
          signal,
        }),
      ),
    getNextPageParam: (last) => nextCursor(last.meta),
  });
}

export function useMyWish(wishId: string) {
  const api = useApi();
  return useQuery({
    queryKey: keys.myWish(wishId),
    queryFn: ({ signal }) =>
      call(api.GET('/me/wishes/{wishId}', { params: { path: { wishId } }, signal })).then(
        (r) => r.data,
      ),
  });
}

/* ---------- NGO ---------- */

export function useNgoProfile(enabled = true) {
  const api = useApi();
  return useQuery({
    queryKey: keys.profile,
    enabled,
    // No profile yet is a normal state (404), not an error.
    queryFn: ({ signal }) =>
      call(api.GET('/ngo/profile', { signal }))
        .then((r) => r.data)
        .catch((e: unknown) => {
          if (e instanceof ApiFailure && e.code === 'not_found') return null;
          throw e;
        }),
  });
}

export function useSaveNgoProfile() {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: NgoProfileInput) => call(api.PUT('/ngo/profile', { body })),
    onSuccess: (r) => qc.setQueryData(keys.profile, r.data),
  });
}

export function useNgoWishes(status: ApiWishStatus) {
  const api = useApi();
  return useInfiniteQuery({
    queryKey: keys.ngoWishes(status),
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam, signal }) =>
      call(
        api.GET('/ngo/wishes', {
          params: { query: { status, limit: PAGE_SIZE, cursor: pageParam } },
          signal,
        }),
      ),
    getNextPageParam: (last) => nextCursor(last.meta),
  });
}

export const DASHBOARD_STATUSES = [
  'PendingReview',
  'Open',
  'Claimed',
  'GiftReceived',
  'Delivered',
] as const satisfies readonly ApiWishStatus[];

/** Counts per status, each capped at COUNT_CAP (the API has no count endpoint). */
export function useNgoCounts() {
  const api = useApi();
  return useQueries({
    queries: DASHBOARD_STATUSES.map((status) => ({
      queryKey: keys.ngoCount(status),
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        call(
          api.GET('/ngo/wishes', { params: { query: { status, limit: COUNT_CAP } }, signal }),
        ).then((r) => ({ count: r.data.length, more: r.meta.hasNext })),
    })),
  });
}

export function useNgoWish(wishId: string) {
  const api = useApi();
  return useQuery({
    queryKey: keys.ngoWish(wishId),
    queryFn: ({ signal }) =>
      call(api.GET('/ngo/wishes/{wishId}', { params: { path: { wishId } }, signal })).then(
        (r) => r.data,
      ),
    // The original letter URL is presigned for 5 minutes; never keep a stale one around.
    staleTime: 60_000,
    gcTime: 4 * 60_000,
  });
}

function afterNgoChange(qc: QueryClient, wish: NgoWish) {
  qc.setQueryData<NgoWish>(keys.ngoWish(wish.wishId), (old) => ({
    ...wish,
    // Mutations don't return the presigned letter URL; keep the one we have.
    originalLetterUrl: wish.originalLetterUrl ?? old?.originalLetterUrl,
  }));
  void qc.invalidateQueries({ queryKey: ['ngo', 'wishes'] });
  void qc.invalidateQueries({ queryKey: ['ngo', 'count'] });
}

export function useReviewWish(wishId: string) {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: ReviewWishRequest) =>
      call(api.PUT('/wishes/{wishId}/review', { params: { path: { wishId } }, body })).then(
        (r) => r.data,
      ),
    onSuccess: (w) => afterNgoChange(qc, w),
  });
}

export function useApproveWish(wishId: string) {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () =>
      call(api.POST('/wishes/{wishId}/approve', { params: { path: { wishId } } })).then(
        (r) => r.data,
      ),
    onSuccess: (w) => {
      afterNgoChange(qc, w);
      void qc.invalidateQueries({ queryKey: ['wishes'] });
    },
  });
}

export function useRejectWish(wishId: string) {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (reason: RejectReason) =>
      call(
        api.POST('/wishes/{wishId}/reject', { params: { path: { wishId } }, body: { reason } }),
      ).then((r) => r.data),
    onSuccess: (w) => afterNgoChange(qc, { ...w, originalLetterUrl: undefined }),
  });
}

export function useUpdateStatus(wishId: string) {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: { status: NgoStatusUpdate; thankYouNotePath?: string }) =>
      call(api.PATCH('/wishes/{wishId}/status', { params: { path: { wishId } }, body })).then(
        (r) => r.data,
      ),
    onSuccess: (r) => afterNgoChange(qc, r.wish),
  });
}

/* ---------- push notifications ---------- */

/** Whether this server sends push notifications, and its public key. */
export function usePushConfig(enabled = true) {
  const api = useApi();
  return useQuery({
    queryKey: keys.pushConfig,
    enabled,
    staleTime: 10 * 60_000,
    queryFn: ({ signal }) => call(api.GET('/push/config', { signal })).then((r) => r.data),
  });
}
