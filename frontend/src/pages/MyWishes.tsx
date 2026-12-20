import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { useMyWishes } from '../api/hooks';
import PageTitle from '../components/PageTitle';
import { EmptyState, ErrorState, Loading } from '../components/States';
import StatusBadge from '../components/StatusBadge';
import WishImage from '../components/WishImage';
import { formatDate } from '../lib/format';

/** Wishes the donor granted, newest first. Route: /my-wishes */
export default function MyWishes() {
  const { t, i18n } = useTranslation();
  const q = useMyWishes();
  const wishes = q.data?.pages.flatMap((p) => p.data) ?? [];

  return (
    <section className="space-y-6">
      <PageTitle title={t('my.title')}>{t('my.title')}</PageTitle>
      <p className="text-ink-soft">{t('my.intro')}</p>
      {q.isPending ? (
        <Loading />
      ) : q.isError ? (
        <ErrorState error={q.error} onRetry={() => q.refetch()} />
      ) : wishes.length === 0 ? (
        <EmptyState
          title={t('my.emptyTitle')}
          action={
            <Link to="/" className="btn-primary">
              {t('my.emptyAction')}
            </Link>
          }
        >
          {t('my.emptyText')}
        </EmptyState>
      ) : (
        <>
          <ul className="space-y-3">
            {wishes.map((w) => (
              <li key={w.wishId} className="card flex flex-wrap items-center gap-4">
                <WishImage
                  src={w.redactedImageUrl}
                  alt=""
                  className="h-20 w-20 shrink-0 rounded-lg"
                />
                <div className="min-w-0 flex-1 space-y-1">
                  <p className="font-wish text-[22px] leading-[30px]">{w.wishText}</p>
                  <div className="flex flex-wrap items-center gap-2">
                    <StatusBadge status={w.status} />
                    <span className="text-sm text-ink-soft">
                      {t('my.grantedOn', { date: formatDate(w.claimedAt, i18n.language) })}
                    </span>
                  </div>
                </div>
                <Link to={`/wishes/${w.wishId}/status`} className="btn-secondary">
                  {t('my.track')}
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
