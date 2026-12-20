import { ArrowLeft, LockSimple } from '@phosphor-icons/react';
import { useEffect, useId, useState } from 'react';
import type { FormEvent } from 'react';
import type { NgoWish, RejectReason, ReviewWishRequest } from '@wish-tree/shared';
import { useTranslation } from 'react-i18next';
import { Link, useParams } from 'react-router-dom';
import { errorKey, fieldErrors } from '../api/errors';
import {
  useApproveWish,
  useNgoWish,
  useNgoWishes,
  useRejectWish,
  useReviewWish,
} from '../api/hooks';
import { TextArea, TextField } from '../components/Field';
import PageTitle from '../components/PageTitle';
import { ErrorState, Loading, Notice } from '../components/States';
import WishImage from '../components/WishImage';
import { letterImageUrl } from '../lib/urls';

const REASONS: RejectReason[] = ['unreadable', 'notAWish', 'unsafe', 'duplicate', 'other'];

interface Form {
  wishText: string;
  city: string;
  childAge: string;
  giftIdea: string;
  giftPrice: string;
}

const toForm = (w: NgoWish): Form => ({
  wishText: w.wishText ?? '',
  city: w.city ?? '',
  childAge: w.childAge === undefined ? '' : String(w.childAge),
  giftIdea: w.giftIdea ?? '',
  giftPrice: w.giftPrice === undefined ? '' : String(w.giftPrice),
});

/** Only changed, non-empty fields: the API can't clear a field, and needs one change at least. */
function changes(w: NgoWish, f: Form): ReviewWishRequest {
  const out: ReviewWishRequest = {};
  const text = f.wishText.trim();
  const city = f.city.trim();
  const idea = f.giftIdea.trim();
  if (text && text !== w.wishText) out.wishText = text;
  if (city && city !== w.city) out.city = city;
  if (idea && idea !== (w.giftIdea ?? '')) out.giftIdea = idea;
  if (f.childAge.trim() !== '') {
    const age = Number(f.childAge);
    if (age !== w.childAge) out.childAge = age;
  }
  if (f.giftPrice.trim() !== '') {
    const price = Number(f.giftPrice);
    if (price !== w.giftPrice) out.giftPrice = price;
  }
  return out;
}

type Errors = Partial<Record<keyof Form, string>>;

function validate(f: Form, t: (k: 'common.required' | 'errors.validation') => string): Errors {
  const e: Errors = {};
  if (!f.wishText.trim()) e.wishText = t('common.required');
  if (!f.city.trim()) e.city = t('common.required');
  const age = f.childAge.trim();
  if (age && !(Number.isInteger(Number(age)) && Number(age) >= 0 && Number(age) <= 18))
    e.childAge = t('errors.validation');
  const price = f.giftPrice.trim();
  if (price && !(Number(price) >= 0 && Number(price) <= 1_000_000))
    e.giftPrice = t('errors.validation');
  return e;
}

/**
 * After a letter is published or turned down: opens the next letter waiting for review. The
 * letter just handled may still be in the cached list, so it is never offered. While the list
 * loads the button is off, and if it cannot be loaded the way back to the list is offered.
 */
function NextLetter({ currentId }: { currentId: string }) {
  const { t } = useTranslation();
  const q = useNgoWishes('PendingReview');
  const listPath = '/ngo/wishes?status=PendingReview';
  const next = q.data?.pages.flatMap((p) => p.data).find((w) => w.wishId !== currentId);

  if (q.isPending || q.isFetching) {
    return (
      <button type="button" className="btn-primary" disabled>
        {t('review.next')}
      </button>
    );
  }
  if (next) {
    return (
      <Link to={`/ngo/wishes/${next.wishId}/review`} className="btn-primary">
        {t('review.next')}
      </Link>
    );
  }
  return (
    <>
      {q.isSuccess && <p className="w-full text-ink-soft">{t('review.noMore')}</p>}
      <Link to={listPath} className="btn-primary">
        {t('review.backToList')}
      </Link>
    </>
  );
}

/**
 * NGO staff compare the original letter with the AI's redacted card, fix the fields, then
 * publish or turn the letter down. Route: /ngo/wishes/:wishId/review
 */
export default function ReviewWish() {
  const { wishId = '' } = useParams();
  const { t } = useTranslation();
  const q = useNgoWish(wishId);
  const review = useReviewWish(wishId);
  const approve = useApproveWish(wishId);
  const reject = useRejectWish(wishId);
  const [form, setForm] = useState<Form | null>(null);
  const [errors, setErrors] = useState<Errors>({});
  const [message, setMessage] = useState<string | null>(null);
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState<RejectReason | null>(null);
  const [letterFailed, setLetterFailed] = useState(false);
  const reasonsId = useId();

  const wish = q.data;
  useEffect(() => {
    if (wish && form === null) setForm(toForm(wish));
  }, [wish, form]);

  if (q.isPending) return <Loading />;
  if (q.isError)
    return (
      <ErrorState
        error={q.error}
        onRetry={() => q.refetch()}
        back={{ to: '/ngo/wishes', label: t('review.backToList') }}
      />
    );
  if (!wish || !form) return <Loading />;

  const title = t('review.title');
  const done = approve.isSuccess || reject.isSuccess;

  if (wish.status !== 'PendingReview' && !done) {
    return (
      <section className="space-y-4">
        <PageTitle title={title}>{title}</PageTitle>
        <Notice tone="warning">{t('review.notInReview')}</Notice>
        <Link to={`/ngo/wishes/${wish.wishId}`} className="btn-secondary">
          {t('letters.open')}
        </Link>
      </section>
    );
  }

  if (done) {
    return (
      <section className="space-y-4">
        <PageTitle title={title}>{title}</PageTitle>
        <Notice>{approve.isSuccess ? t('review.published') : t('review.rejected')}</Notice>
        <div className="flex flex-wrap gap-3">
          <NextLetter currentId={wish.wishId} />
          <Link to="/ngo" className="btn-secondary">
            {t('nav.dashboard')}
          </Link>
        </div>
      </section>
    );
  }

  const set = (k: keyof Form) => (e: { target: { value: string } }) => {
    setForm({ ...form, [k]: e.target.value });
    setMessage(null);
  };
  const pending = changes(wish, form);
  const dirty = Object.keys(pending).length > 0;
  const busy = review.isPending || approve.isPending || reject.isPending;
  const serverErrors = fieldErrors(review.error);
  const fieldError = (k: keyof Form) => errors[k] ?? serverErrors[k];

  const check = () => {
    const e = validate(form, t);
    setErrors(e);
    return Object.keys(e).length === 0;
  };

  const onSave = async (e: FormEvent) => {
    e.preventDefault();
    if (!check() || !dirty) return;
    await review.mutateAsync(pending).then(
      (w) => {
        setForm(toForm(w));
        setMessage(t('review.saved'));
      },
      () => undefined,
    );
  };

  // Publishing saves any edits first, so staff never lose a correction.
  const onPublish = async () => {
    if (!check()) return;
    try {
      if (dirty) await review.mutateAsync(pending);
      await approve.mutateAsync();
    } catch {
      // Shown below from the mutation's error.
    }
  };

  const onReject = async (e: FormEvent) => {
    e.preventDefault();
    if (reason) await reject.mutateAsync(reason).catch(() => undefined);
  };

  const letter = letterImageUrl(wish.originalLetterUrl);
  const actionError = review.error ?? approve.error ?? reject.error;

  return (
    <section className="space-y-6">
      <Link to="/ngo/wishes?status=PendingReview" className="btn-quiet -ml-3">
        <ArrowLeft size={20} weight="duotone" aria-hidden="true" /> {t('review.backToList')}
      </Link>
      <PageTitle title={title}>{title}</PageTitle>
      <p className="max-w-prose text-ink-soft">{t('review.intro')}</p>
      {!wish.wishText && <Notice tone="warning">{t('review.manualEntry')}</Notice>}

      <div className="grid gap-6 md:grid-cols-2">
        <section aria-labelledby="original-title" className="card space-y-3">
          <h2 id="original-title" className="text-xl font-semibold">
            {t('review.original')}
          </h2>
          <p className="flex items-center gap-1.5 text-sm text-ink-soft">
            <LockSimple size={16} weight="duotone" aria-hidden="true" />{' '}
            {t('review.originalPrivate')}
          </p>
          {letter && !letterFailed ? (
            <a href={letter} target="_blank" rel="noopener noreferrer" className="block">
              <img
                src={letter}
                alt={t('review.originalAlt')}
                referrerPolicy="no-referrer"
                onError={() => setLetterFailed(true)}
                className="max-h-[32rem] w-full rounded-lg bg-marigold-50 object-contain"
              />
            </a>
          ) : (
            <div className="space-y-3 rounded-lg bg-marigold-50 p-4">
              <p>{letter ? t('review.originalExpired') : t('review.noOriginal')}</p>
              <button
                type="button"
                className="btn-secondary"
                onClick={() => {
                  setLetterFailed(false);
                  void q.refetch();
                }}
              >
                {t('review.reloadOriginal')}
              </button>
            </div>
          )}
        </section>

        <section aria-labelledby="card-title" className="card space-y-4">
          <h2 id="card-title" className="text-xl font-semibold">
            {t('review.card')}
          </h2>
          <WishImage
            src={wish.redactedImageUrl}
            alt={t('wish.letterAlt')}
            fit="contain"
            className="max-h-[32rem] w-full rounded-lg"
          />
          <form id="review-form" className="space-y-4" onSubmit={onSave} noValidate>
            <TextArea
              label={t('review.wishText')}
              hint={t('review.wishTextHint')}
              value={form.wishText}
              onChange={set('wishText')}
              error={fieldError('wishText')}
              required
              maxLength={2000}
            />
            <TextField
              label={t('review.city')}
              value={form.city}
              onChange={set('city')}
              error={fieldError('city')}
              autoComplete="off"
              required
              maxLength={100}
            />
            <div className="grid grid-cols-2 gap-4">
              <TextField
                label={t('review.childAge')}
                type="number"
                inputMode="numeric"
                min={0}
                max={18}
                value={form.childAge}
                onChange={set('childAge')}
                error={fieldError('childAge')}
              />
              <TextField
                label={t('review.giftPrice')}
                type="number"
                inputMode="decimal"
                min={0}
                value={form.giftPrice}
                onChange={set('giftPrice')}
                error={fieldError('giftPrice')}
              />
            </div>
            <TextField
              label={t('review.giftIdea')}
              value={form.giftIdea}
              onChange={set('giftIdea')}
              error={fieldError('giftIdea')}
              maxLength={200}
            />
            <button type="submit" className="btn-secondary" disabled={busy || !dirty}>
              {review.isPending ? t('common.saving') : t('review.save')}
            </button>
          </form>
        </section>
      </div>

      {message && <Notice>{message}</Notice>}
      {actionError && <Notice tone="error">{t(errorKey(actionError))}</Notice>}

      <div className="card space-y-3 border-pine/30">
        <p>{t('review.publishHint')}</p>
        <button type="button" className="btn-primary" onClick={onPublish} disabled={busy}>
          {approve.isPending ? t('common.saving') : t('review.publish')}
        </button>
      </div>

      <div className="space-y-3">
        {!rejecting ? (
          <button
            type="button"
            className="btn-danger"
            onClick={() => setRejecting(true)}
            disabled={busy}
          >
            {t('review.reject')}
          </button>
        ) : (
          <form className="card space-y-4 border-berry-700/30" onSubmit={onReject}>
            <fieldset aria-describedby={reasonsId}>
              <legend className="text-lg font-semibold">{t('review.rejectTitle')}</legend>
              <div className="mt-3 space-y-1">
                {REASONS.map((r) => (
                  <label key={r} className="flex min-h-tap items-center gap-3">
                    <input
                      type="radio"
                      name="reason"
                      value={r}
                      checked={reason === r}
                      onChange={() => setReason(r)}
                      className="h-5 w-5 accent-berry-700"
                    />
                    {t(`review.reasons.${r}`)}
                  </label>
                ))}
              </div>
            </fieldset>
            <p id={reasonsId} className="text-ink-soft">
              {t('review.rejectWarning')}
            </p>
            <div className="flex flex-wrap gap-3">
              <button type="submit" className="btn-danger" disabled={!reason || busy}>
                {t('review.rejectConfirm')}
              </button>
              <button type="button" className="btn-quiet" onClick={() => setRejecting(false)}>
                {t('common.cancel')}
              </button>
            </div>
          </form>
        )}
      </div>
    </section>
  );
}
