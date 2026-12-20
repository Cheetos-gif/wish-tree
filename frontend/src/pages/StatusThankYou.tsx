import { ArrowLeft } from '@phosphor-icons/react';
import { useTranslation } from 'react-i18next';
import { Link, useParams } from 'react-router-dom';
import { useMyWish } from '../api/hooks';
import DropOffCard from '../components/DropOffCard';
import PageTitle from '../components/PageTitle';
import ProgressSteps from '../components/ProgressSteps';
import { ErrorState, Loading, Notice } from '../components/States';
import WishImage from '../components/WishImage';

/** Where the donor's gift is, and the child's thank-you note. Route: /wishes/:wishId/status */
export default function StatusThankYou() {
  const { wishId = '' } = useParams();
  const { t } = useTranslation();
  const q = useMyWish(wishId);

  if (q.isPending) return <Loading />;
  if (q.isError)
    return (
      <ErrorState
        error={q.error}
        onRetry={() => q.refetch()}
        back={{ to: '/my-wishes', label: t('nav.myWishes') }}
      />
    );
  const wish = q.data;
  const title = t('track.title');

  return (
    <section className="max-w-2xl space-y-6">
      <Link to="/my-wishes" className="btn-quiet -ml-3">
        <ArrowLeft size={20} weight="duotone" aria-hidden="true" /> {t('nav.myWishes')}
      </Link>
      <PageTitle title={title}>{title}</PageTitle>
      <p className="font-wish text-[30px] font-bold leading-[38px]">{wish.wishText}</p>

      <section className="card">
        <ProgressSteps
          label={title}
          steps={[
            { label: t('track.stepClaimed'), at: wish.claimedAt },
            { label: t('track.stepReceived'), at: wish.giftReceivedAt },
            { label: t('track.stepDelivered'), at: wish.deliveredAt },
          ]}
        />
      </section>

      {wish.status === 'Claimed' &&
        (wish.dropOff ? (
          <DropOffCard dropOff={wish.dropOff} title={t('track.dropOffTitle')} />
        ) : (
          <Notice tone="warning">{t('track.noDropOff')}</Notice>
        ))}

      <section aria-labelledby="note-title" className="card space-y-3">
        <h2 id="note-title" className="text-xl font-semibold">
          {t('track.thankYouTitle')}
        </h2>
        {wish.thankYouNoteUrl ? (
          <WishImage
            src={wish.thankYouNoteUrl}
            alt={t('track.thankYouAlt')}
            className="max-h-[32rem] w-full rounded-lg"
          />
        ) : (
          <p className="text-ink-soft">{t('track.noNote')}</p>
        )}
      </section>
    </section>
  );
}
