import { ArrowLeft, LockSimple } from '@phosphor-icons/react';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import { errorKey, isFailure } from '../api/errors';
import { useClaimWish, useWish } from '../api/hooks';
import { useAuth } from '../auth/AuthProvider';
import PageTitle from '../components/PageTitle';
import Postmark from '../components/Postmark';
import RibbonBow from '../components/RibbonBow';
import { ErrorState, Loading, Notice } from '../components/States';
import StatusBadge from '../components/StatusBadge';
import WishImage from '../components/WishImage';
import { formatPrice } from '../lib/format';

/** One wish, and the claim with a confirmation step. Route: /wishes/:wishId */
export default function WishDetail() {
  const { wishId = '' } = useParams();
  const { t, i18n } = useTranslation();
  const { status: authStatus, hasGroup } = useAuth();
  const location = useLocation();
  const navigate = useNavigate();
  const q = useWish(wishId);
  const claim = useClaimWish(wishId);
  const [confirming, setConfirming] = useState(false);
  const confirmRef = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    if (confirming) confirmRef.current?.focus();
  }, [confirming]);

  if (q.isPending) return <Loading />;
  if (q.isError)
    return (
      <ErrorState
        error={q.error}
        onRetry={() => q.refetch()}
        back={{ to: '/', label: t('wish.backToBoard') }}
      />
    );
  const wish = q.data;
  const price = formatPrice(wish.giftPrice, i18n.language);
  const taken = isFailure(claim.error, 'conflict');

  const onClaim = () =>
    claim.mutateAsync().then(
      (result) => navigate(`/wishes/${wishId}/claimed`, { state: { result } }),
      () => setConfirming(false),
    );

  let action;
  if (taken) {
    action = (
      <Notice tone="warning">
        <p>{t('wish.taken')}</p>
        <Link to="/" className="btn-primary mt-3">
          {t('claimed.more')}
        </Link>
      </Notice>
    );
  } else if (wish.status !== 'Open') {
    action = <Notice tone="warning">{t('wish.notOpen')}</Notice>;
  } else if (authStatus !== 'signedIn') {
    const next = encodeURIComponent(location.pathname);
    action = (
      <Link to={`/sign-in?next=${next}`} className="btn-primary w-full sm:w-auto">
        {t('wish.signInToGrant')}
      </Link>
    );
  } else if (!hasGroup('donor')) {
    action = <Notice tone="warning">{t('access.donorText')}</Notice>;
  } else if (!confirming) {
    action = (
      <button
        type="button"
        className="btn-primary w-full sm:w-auto"
        onClick={() => setConfirming(true)}
      >
        {t('wish.grant')}
      </button>
    );
  } else {
    action = (
      <div className="space-y-3 rounded-xl border-2 border-berry-700/40 bg-berry-50 p-4">
        <h3 ref={confirmRef} tabIndex={-1} className="text-xl font-semibold focus:outline-none">
          {t('wish.confirmTitle')}
        </h3>
        <p>{t('wish.confirmText')}</p>
        <div className="flex flex-wrap gap-3">
          <button
            type="button"
            className="btn-primary"
            onClick={onClaim}
            disabled={claim.isPending}
          >
            {claim.isPending ? t('wish.claiming') : t('wish.confirmYes')}
          </button>
          <button
            type="button"
            className="btn-secondary"
            onClick={() => setConfirming(false)}
            disabled={claim.isPending}
          >
            {t('wish.confirmNo')}
          </button>
        </div>
      </div>
    );
  }

  return (
    <article className="watermark space-y-6">
      <Link to="/" className="btn-quiet -ml-3">
        <ArrowLeft size={20} weight="duotone" aria-hidden="true" /> {t('wish.backToBoard')}
      </Link>
      <div className="grid items-start gap-6 md:grid-cols-2">
        <div className="relative rounded-postcard border border-line bg-card p-5 shadow-postcard">
          {wish.status === 'Claimed' && (
            <RibbonBow className="absolute -top-3.5 left-1/2 -translate-x-1/2" />
          )}
          <div className="flex items-start justify-between gap-3">
            <StatusBadge status={wish.status} />
            <div className="flex items-start gap-3">
              {wish.childAge !== undefined && (
                <div className="stamp">{t('common.age', { count: wish.childAge })}</div>
              )}
              <Postmark city={wish.city} createdAt={wish.createdAt} />
            </div>
          </div>
          <WishImage
            src={wish.redactedImageUrl}
            alt={t('wish.letterAlt')}
            className="mt-4 max-h-[28rem] w-full rounded-postcard border border-line"
          />
          <div className="mt-4">
            <PageTitle title={wish.wishText.slice(0, 60)}>
              <span className="ruled block font-wish text-[30px] font-bold leading-[38px] text-ink [--rule:38px]">
                {wish.wishText}
              </span>
            </PageTitle>
          </div>
          <dl className="mt-4 grid grid-cols-2 gap-3 border-t border-dashed border-line pt-4">
            {wish.childAge !== undefined && (
              <div>
                <dt className="text-sm text-ink-soft">{t('review.childAge')}</dt>
                <dd className="font-semibold">{t('common.age', { count: wish.childAge })}</dd>
              </div>
            )}
            <div>
              <dt className="text-sm text-ink-soft">{t('wish.city')}</dt>
              <dd className="font-semibold">{wish.city}</dd>
            </div>
            {wish.giftIdea && (
              <div>
                <dt className="text-sm text-ink-soft">{t('wish.giftIdea')}</dt>
                <dd className="font-semibold">{wish.giftIdea}</dd>
              </div>
            )}
            {price && (
              <div>
                <dt className="text-sm text-ink-soft">{t('board.price')}</dt>
                <dd className="font-semibold">{t('common.aboutPrice', { price })}</dd>
              </div>
            )}
          </dl>
        </div>

        <section aria-labelledby="grant-title" className="card space-y-3">
          <h2 id="grant-title" className="text-xl font-semibold">
            {t('wish.grantTitle')}
          </h2>
          <p>{t('wish.grantText')}</p>
          {action}
          {claim.error && !taken && <Notice tone="error">{t(errorKey(claim.error))}</Notice>}
          <p className="flex items-center gap-1.5 text-sm text-ink-soft">
            <LockSimple size={16} weight="duotone" aria-hidden="true" /> {t('common.privacyNote')}
          </p>
        </section>
      </div>
    </article>
  );
}
