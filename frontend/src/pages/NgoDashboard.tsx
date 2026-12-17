import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { DASHBOARD_STATUSES, useNgoCounts, useNgoProfile } from '../api/hooks';
import { useAuth } from '../auth/AuthProvider';
import PageTitle from '../components/PageTitle';
import { ErrorState, Notice } from '../components/States';

const labels = {
  PendingReview: 'ngo.toReview',
  Open: 'ngo.open',
  Claimed: 'ngo.claimed',
  GiftReceived: 'ngo.received',
  Delivered: 'ngo.delivered',
} as const;

/** NGO home: what needs doing, and counts by status. Route: /ngo */
export default function NgoDashboard() {
  const { t } = useTranslation();
  const { session } = useAuth();
  const linked = Boolean(session?.ngoId);
  const profile = useNgoProfile(linked);
  const counts = useNgoCounts();

  const title = profile.data?.name
    ? t('ngo.greeting', { name: profile.data.name })
    : t('ngo.dashboardTitle');
  const toReview = counts[0]?.data?.count ?? 0;
  const failed = counts.find((c) => c.isError);

  return (
    <section className="space-y-6">
      <PageTitle title={t('ngo.dashboardTitle')}>{title}</PageTitle>

      {!linked && <Notice tone="warning">{t('profile.noNgo')}</Notice>}

      {linked && profile.isSuccess && profile.data === null && (
        <div className="card border-marigold-700/30 bg-marigold-50">
          <h2 className="text-xl font-semibold">{t('ngo.profileMissingTitle')}</h2>
          <p className="mt-1">{t('ngo.profileMissingText')}</p>
          <Link to="/ngo/profile" className="btn-primary mt-4">
            {t('ngo.profileMissingAction')}
          </Link>
        </div>
      )}

      <div className="flex flex-wrap gap-3">
        {toReview > 0 ? (
          <>
            <Link to="/ngo/wishes?status=PendingReview" className="btn-primary">
              {t('ngo.reviewNow')} ({toReview})
            </Link>
            <Link to="/ngo/upload" className="btn-secondary">
              {t('ngo.uploadAction')}
            </Link>
          </>
        ) : (
          <Link to="/ngo/upload" className="btn-primary">
            {t('ngo.uploadAction')}
          </Link>
        )}
      </div>

      <section aria-labelledby="counts-title" className="space-y-3">
        <h2 id="counts-title" className="text-xl font-semibold">
          {t('ngo.countsTitle')}
        </h2>
        {failed ? (
          <ErrorState error={failed.error} onRetry={() => counts.forEach((c) => c.refetch())} />
        ) : (
          <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
            {DASHBOARD_STATUSES.map((status, i) => {
              const c = counts[i]?.data;
              const value = c
                ? c.more
                  ? t('ngo.countMore', { count: c.count })
                  : String(c.count)
                : '…';
              return (
                <li key={status}>
                  <Link
                    to={`/ngo/wishes?status=${status}`}
                    className="card flex min-h-[6.5rem] flex-col justify-between hover:border-pine"
                  >
                    <span className="font-heading text-3xl font-bold text-pine">{value}</span>
                    <span className="font-semibold">{t(labels[status])}</span>
                  </Link>
                </li>
              );
            })}
          </ul>
        )}
        {counts.every((c) => c.isSuccess) && toReview === 0 && (
          <p className="text-ink-soft">{t('ngo.nothingToReview')}</p>
        )}
      </section>
    </section>
  );
}
