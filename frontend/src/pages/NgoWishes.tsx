import type { ApiWishStatus, NgoWish } from '@wish-tree/shared';
import { isWishStatus } from '@wish-tree/shared';
import { useTranslation } from 'react-i18next';
import { Link, useSearchParams } from 'react-router-dom';
import { useNgoWishes } from '../api/hooks';
import PageTitle from '../components/PageTitle';
import { EmptyState, ErrorState, Loading } from '../components/States';
import StatusBadge from '../components/StatusBadge';
import WishImage from '../components/WishImage';
import { formatDate } from '../lib/format';

const TABS: ApiWishStatus[] = [
  'PendingReview',
  'Open',
  'Claimed',
  'GiftReceived',
  'Delivered',
  'Rejected',
];

export const ngoWishPath = (w: Pick<NgoWish, 'wishId' | 'status'>) =>
  w.status === 'PendingReview' ? `/ngo/wishes/${w.wishId}/review` : `/ngo/wishes/${w.wishId}`;

/** The NGO's letters, one status at a time. Route: /ngo/wishes?status= */
export default function NgoWishes() {
  const { t, i18n } = useTranslation();
  const [params, setParams] = useSearchParams();
  const raw = params.get('status');
  const status: ApiWishStatus = isWishStatus(raw) ? raw : 'PendingReview';
  const q = useNgoWishes(status);
  const wishes = q.data?.pages.flatMap((p) => p.data) ?? [];

  return (
    <section className="space-y-6">
      <PageTitle title={t('letters.title')}>{t('letters.title')}</PageTitle>

      <nav aria-label={t('letters.tabsLabel')} className="-mx-1 overflow-x-auto">
        <ul className="flex gap-2 px-1 pb-1">
          {TABS.map((s) => (
            <li key={s}>
              <button
                type="button"
                aria-current={s === status ? 'page' : undefined}
                onClick={() => setParams({ status: s })}
                className={`min-h-tap whitespace-nowrap rounded-full border-2 px-4 font-semibold ${
                  s === status
                    ? 'border-pine bg-pine text-white'
                    : 'border-ink/20 bg-card text-ink hover:border-pine'
                }`}
              >
                {t(`status.${s}`)}
              </button>
            </li>
          ))}
        </ul>
      </nav>

      {q.isPending ? (
        <Loading />
      ) : q.isError ? (
        <ErrorState error={q.error} onRetry={() => q.refetch()} />
      ) : wishes.length === 0 ? (
        <EmptyState
          title={t(`letters.empty.${status}`)}
          action={
            status === 'PendingReview' ? (
              <Link to="/ngo/upload" className="btn-primary">
                {t('ngo.uploadAction')}
              </Link>
            ) : undefined
          }
        />
      ) : (
        <>
          <ul className="space-y-3">
            {wishes.map((w) => (
              <li key={w.wishId} className="card flex gap-4">
                <WishImage
                  src={w.redactedImageUrl}
                  alt={t('wish.letterAlt')}
                  className="h-24 w-20 shrink-0 rounded-lg"
                />
                <div className="min-w-0 flex-1 space-y-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <StatusBadge status={w.status} />
                    <span className="text-sm text-ink-soft">
                      {t('letters.uploadedOn', { date: formatDate(w.createdAt, i18n.language) })}
                    </span>
                  </div>
                  <p className="line-clamp-2 font-wish text-[22px] leading-[30px]">
                    {w.wishText || '…'}
                  </p>
                  <p className="text-sm text-ink-soft">{w.city}</p>
                </div>
                <Link
                  to={ngoWishPath(w)}
                  className={`${w.status === 'PendingReview' ? 'btn-primary' : 'btn-secondary'} self-center`}
                >
                  {w.status === 'PendingReview' ? t('letters.check') : t('letters.open')}
                  <span className="sr-only">: {w.wishText.slice(0, 60)}</span>
                </Link>
              </li>
            ))}
          </ul>
          {q.hasNextPage && (
            <button
              type="button"
              className="btn-secondary"
              onClick={() => q.fetchNextPage()}
              disabled={q.isFetchingNextPage}
            >
              {q.isFetchingNextPage ? t('common.loading') : t('common.showMore')}
            </button>
          )}
        </>
      )}
    </section>
  );
}
