import { ArrowLeft, Camera } from '@phosphor-icons/react';
import { useState } from 'react';
import type { ChangeEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useParams } from 'react-router-dom';
import { useApi, usePhotoPrep, useUploadTransport } from '../api/ApiProvider';
import { errorKey, isFailure } from '../api/errors';
import { useNgoWish, useUpdateStatus } from '../api/hooks';
import { ACCEPTED_TYPES, checkPhoto, uploadPhoto } from '../api/upload';
import PageTitle from '../components/PageTitle';
import ProgressSteps from '../components/ProgressSteps';
import { ErrorState, Loading, Notice } from '../components/States';
import StatusBadge from '../components/StatusBadge';
import WishImage from '../components/WishImage';
import { formatPrice } from '../lib/format';

// The note path survives a reload of this tab (the pipeline may take a minute to redact it).
const noteKey = (wishId: string) => `wishtree.note.${wishId}`;
const readNote = (wishId: string) => {
  try {
    return window.sessionStorage.getItem(noteKey(wishId));
  } catch {
    return null;
  }
};
const saveNote = (wishId: string, path: string | null) => {
  try {
    if (path) window.sessionStorage.setItem(noteKey(wishId), path);
    else window.sessionStorage.removeItem(noteKey(wishId));
  } catch {
    // Storage blocked: the path lives in memory only.
  }
};

/** One wish after review: record the gift's progress and the thank-you note. Route: /ngo/wishes/:wishId */
export default function NgoManageWish() {
  const { wishId = '' } = useParams();
  const { t, i18n } = useTranslation();
  const api = useApi();
  const transport = useUploadTransport();
  const prepare = usePhotoPrep();
  const q = useNgoWish(wishId);
  const update = useUpdateStatus(wishId);
  const [notePath, setNotePath] = useState<string | null>(() => readNote(wishId));
  const [noteState, setNoteState] = useState<'idle' | 'uploading' | 'error'>('idle');
  const [noteError, setNoteError] = useState<string | null>(null);
  const [progress, setProgress] = useState(0);
  const [result, setResult] = useState<string | null>(null);

  if (q.isPending) return <Loading />;
  if (q.isError)
    return (
      <ErrorState
        error={q.error}
        onRetry={() => q.refetch()}
        back={{ to: '/ngo/wishes', label: t('review.backToList') }}
      />
    );
  const wish = q.data;

  const onNote = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    const problem = checkPhoto(file);
    if (problem) {
      setNoteState('error');
      setNoteError(t(`upload.${problem}`, { name: file.name }));
      return;
    }
    setNoteState('uploading');
    setNoteError(null);
    try {
      const form = await uploadPhoto(api, file, {
        purpose: 'thankYou',
        wishId,
        transport,
        prepare,
        onProgress: setProgress,
      });
      setNotePath(form.thankYouNotePath ?? null);
      saveNote(wishId, form.thankYouNotePath ?? null);
      setNoteState('idle');
    } catch (err) {
      setNoteState('error');
      setNoteError(t(errorKey(err)));
    }
  };

  const markReceived = () =>
    update.mutateAsync({ status: 'GiftReceived' }).then(
      () => setResult(t('manage.received')),
      () => undefined,
    );

  const deliver = (withNote: boolean) =>
    update
      .mutateAsync({
        status: 'Delivered',
        thankYouNotePath: withNote ? (notePath ?? undefined) : undefined,
      })
      .then(
        (r) => {
          saveNote(wishId, null);
          setResult(r.emailSent === false ? t('manage.emailNotSent') : t('manage.delivered'));
        },
        () => undefined,
      );

  const noteNotReady = isFailure(update.error, 'note_not_ready');
  const price = formatPrice(wish.giftPrice, i18n.language);
  const title = t('manage.title');

  return (
    <section className="space-y-6">
      <Link to={`/ngo/wishes?status=${wish.status}`} className="btn-quiet -ml-3">
        <ArrowLeft size={20} weight="duotone" aria-hidden="true" /> {t('review.backToList')}
      </Link>
      <PageTitle title={title}>{title}</PageTitle>

      <div className="card grid gap-4 sm:grid-cols-[10rem_1fr]">
        <WishImage
          src={wish.redactedImageUrl}
          alt={t('wish.letterAlt')}
          className="h-48 w-full rounded-lg sm:w-40"
        />
        <div className="space-y-2">
          <StatusBadge status={wish.status} />
          <p className="font-wish text-[30px] font-bold leading-[38px]">{wish.wishText}</p>
          <p className="text-ink-soft">
            {[wish.city, wish.giftIdea, price].filter(Boolean).join(' · ')}
          </p>
        </div>
      </div>

      {result && <Notice>{result}</Notice>}
      {update.error && !noteNotReady && <Notice tone="error">{t(errorKey(update.error))}</Notice>}

      {wish.status === 'PendingReview' && (
        <Notice tone="warning">
          <p>{t('manage.pendingNotice')}</p>
          <Link to={`/ngo/wishes/${wish.wishId}/review`} className="btn-primary mt-3">
            {t('manage.goReview')}
          </Link>
        </Notice>
      )}
      {wish.status === 'Open' && <Notice tone="warning">{t('manage.openNotice')}</Notice>}
      {wish.status === 'Rejected' && <Notice tone="warning">{t('manage.rejectedNotice')}</Notice>}

      {['Claimed', 'GiftReceived', 'Delivered'].includes(wish.status) && (
        <section aria-labelledby="progress-title" className="card space-y-4">
          <h2 id="progress-title" className="text-xl font-semibold">
            {t('manage.progress')}
          </h2>
          <ProgressSteps
            label={t('manage.progress')}
            steps={[
              { label: t('status.Claimed'), at: wish.claimedAt },
              { label: t('status.GiftReceived'), at: wish.giftReceivedAt },
              { label: t('status.Delivered'), at: wish.deliveredAt },
            ]}
          />
        </section>
      )}

      {wish.status === 'Claimed' && (
        <div className="card space-y-3">
          <p>{t('manage.claimedNotice')}</p>
          <p className="text-ink-soft">{t('manage.markReceivedHint')}</p>
          <button
            type="button"
            className="btn-primary"
            onClick={markReceived}
            disabled={update.isPending}
          >
            {update.isPending ? t('common.saving') : t('manage.markReceived')}
          </button>
        </div>
      )}

      {wish.status === 'GiftReceived' && (
        <>
          <section aria-labelledby="note-title" className="card space-y-3">
            <h2 id="note-title" className="text-xl font-semibold">
              {t('manage.noteTitle')}
            </h2>
            <p className="text-ink-soft">{t('manage.noteText')}</p>
            <input
              id="note-photo"
              type="file"
              accept={ACCEPTED_TYPES.join(',')}
              onChange={onNote}
              disabled={noteState === 'uploading'}
              className="sr-only"
            />
            <label htmlFor="note-photo" className="btn-secondary cursor-pointer">
              <Camera size={20} weight="duotone" aria-hidden="true" /> {t('manage.noteChoose')}
            </label>
            {noteState === 'uploading' && (
              <progress
                className="h-2 w-full accent-pine"
                max={1}
                value={progress}
                aria-label={t('manage.noteTitle')}
              />
            )}
            {notePath && noteState === 'idle' && <Notice>{t('manage.noteUploaded')}</Notice>}
            {noteError && <Notice tone="error">{noteError}</Notice>}
          </section>

          <div className="card space-y-3">
            <p className="text-ink-soft">{t('manage.deliverHint')}</p>
            {noteNotReady && <Notice tone="warning">{t('manage.noteNotReady')}</Notice>}
            <div className="flex flex-wrap gap-3">
              <button
                type="button"
                className="btn-primary"
                onClick={() => deliver(true)}
                disabled={update.isPending || noteState === 'uploading'}
              >
                {update.isPending ? t('common.saving') : t('manage.deliver')}
              </button>
              {noteNotReady && (
                <button
                  type="button"
                  className="btn-secondary"
                  onClick={() => deliver(false)}
                  disabled={update.isPending}
                >
                  {t('manage.deliverWithoutNote')}
                </button>
              )}
            </div>
          </div>
        </>
      )}

      {wish.status === 'Delivered' && (
        <div className="card space-y-3">
          <p>{t('manage.deliveredNotice')}</p>
          {wish.thankYouNoteUrl && (
            <WishImage
              src={wish.thankYouNoteUrl}
              alt={t('track.thankYouAlt')}
              className="max-h-80 w-full rounded-lg"
            />
          )}
        </div>
      )}
    </section>
  );
}
