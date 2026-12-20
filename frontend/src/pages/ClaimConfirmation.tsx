import { Confetti } from '@phosphor-icons/react';
import type { ClaimResult } from '@wish-tree/shared';
import { useTranslation } from 'react-i18next';
import { Link, useLocation, useParams } from 'react-router-dom';
import { useMyWish } from '../api/hooks';
import DropOffCard from '../components/DropOffCard';
import Mascot from '../components/Mascot';
import PageTitle from '../components/PageTitle';
import { ErrorState, Loading, Notice } from '../components/States';

/**
 * Thank-you after a claim, with where to send the gift. Uses the claim response when we just
 * claimed, or reloads the donor's copy of the wish. Route: /wishes/:wishId/claimed
 */
export default function ClaimConfirmation() {
  const { wishId = '' } = useParams();
  const { t } = useTranslation();
  const state = useLocation().state as { result?: ClaimResult } | null;
  const fresh = state?.result;
  const q = useMyWish(wishId);

  if (!fresh && q.isPending) return <Loading />;
  if (!fresh && q.isError)
    return (
      <ErrorState
        error={q.error}
        onRetry={() => q.refetch()}
        back={{ to: '/my-wishes', label: t('nav.myWishes') }}
      />
    );

  const dropOff = fresh ? fresh.dropOff : q.data?.dropOff;
  const title = t('claimed.title');

  return (
    <section className="max-w-2xl space-y-6">
      {/* An airmail border: 6px of stripe round the card. */}
      <div className="airmail rounded-2xl p-1.5">
        <div className="overflow-hidden rounded-xl bg-card">
          <Mascot />
          <div className="space-y-2 px-5 pb-5 pt-3">
            <Confetti size={40} weight="duotone" aria-hidden="true" className="text-marigold-700" />
            <PageTitle title={title}>{title}</PageTitle>
          </div>
        </div>
      </div>

      {dropOff ? (
        <>
          <DropOffCard dropOff={dropOff} title={t('claimed.dropOffTitle')} />
          {fresh && (
            <Notice tone={fresh.emailSent ? 'success' : 'warning'}>
              {fresh.emailSent ? t('claimed.emailSent') : t('claimed.emailNotSent')}
            </Notice>
          )}
        </>
      ) : (
        <Notice tone="warning">{t('claimed.noDropOff')}</Notice>
      )}

      <section aria-labelledby="next-title" className="card space-y-3">
        <h2 id="next-title" className="text-xl font-semibold">
          {t('claimed.nextTitle')}
        </h2>
        <ol className="list-decimal space-y-1 pl-6">
          <li>{t('claimed.step1')}</li>
          <li>{t('claimed.step2')}</li>
          <li>{t('claimed.step3')}</li>
        </ol>
      </section>

      <div className="flex flex-wrap gap-3">
        <Link to={`/wishes/${wishId}/status`} className="btn-primary">
          {t('claimed.track')}
        </Link>
        <Link to="/" className="btn-secondary">
          {t('claimed.more')}
        </Link>
      </div>
    </section>
  );
}
