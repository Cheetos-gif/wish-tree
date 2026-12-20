import { Camera, X } from '@phosphor-icons/react';
import { useEffect, useRef, useState } from 'react';
import type { ChangeEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { useApi, usePhotoPrep, useUploadTransport } from '../api/ApiProvider';
import { errorKey } from '../api/errors';
import { ACCEPTED_TYPES, checkPhoto, uploadPhoto } from '../api/upload';
import PageTitle from '../components/PageTitle';
import { Notice } from '../components/States';

type ItemState = 'waiting' | 'uploading' | 'done' | 'failed';

interface Item {
  id: string;
  file: File;
  preview: string;
  state: ItemState;
  progress: number;
  error?: string;
}

let nextId = 0;

/** NGO staff photograph letters and upload them, several at a time. Route: /ngo/upload */
export default function UploadLetters() {
  const { t } = useTranslation();
  const api = useApi();
  const transport = useUploadTransport();
  const prepare = usePhotoPrep();
  const [items, setItems] = useState<Item[]>([]);
  const [problems, setProblems] = useState<string[]>([]);
  const [running, setRunning] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const itemsRef = useRef(items);
  itemsRef.current = items;

  // Free the preview URLs when leaving the page.
  useEffect(() => () => itemsRef.current.forEach((i) => URL.revokeObjectURL(i.preview)), []);

  const update = (id: string, patch: Partial<Item>) =>
    setItems((list) => list.map((i) => (i.id === id ? { ...i, ...patch } : i)));

  const onPick = (e: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? []);
    e.target.value = '';
    const bad: string[] = [];
    const good: Item[] = [];
    for (const file of files) {
      const problem = checkPhoto(file);
      if (problem) bad.push(t(`upload.${problem}`, { name: file.name }));
      else
        good.push({
          id: `f${nextId++}`,
          file,
          preview: URL.createObjectURL(file),
          state: 'waiting',
          progress: 0,
        });
    }
    setProblems(bad);
    setItems((list) => [...list.filter((i) => i.state !== 'done'), ...good]);
  };

  const remove = (item: Item) => {
    URL.revokeObjectURL(item.preview);
    setItems((list) => list.filter((i) => i.id !== item.id));
  };

  // One at a time: NGO offices often have slow mobile data.
  const start = async () => {
    setRunning(true);
    const todo = items.filter((i) => i.state === 'waiting' || i.state === 'failed');
    for (const item of todo) {
      update(item.id, { state: 'uploading', progress: 0, error: undefined });
      try {
        await uploadPhoto(api, item.file, {
          transport,
          prepare,
          onProgress: (p) => update(item.id, { progress: p }),
        });
        update(item.id, { state: 'done', progress: 1 });
      } catch (err) {
        update(item.id, { state: 'failed', error: t(errorKey(err)) });
      }
    }
    setRunning(false);
  };

  const pending = items.filter((i) => i.state === 'waiting').length;
  const failed = items.filter((i) => i.state === 'failed').length;
  const done = items.filter((i) => i.state === 'done').length;
  const allDone = items.length > 0 && done === items.length && !running;

  return (
    <section className="space-y-6">
      <PageTitle title={t('upload.title')}>{t('upload.title')}</PageTitle>
      <p className="max-w-prose">{t('upload.intro')}</p>
      {__LOCAL_DEV__ && (
        <Notice tone="warning">
          <p>{t('local.uploadNotice')}</p>
        </Notice>
      )}

      <div className="card space-y-3">
        <input
          ref={inputRef}
          id="letter-photos"
          type="file"
          accept={ACCEPTED_TYPES.join(',')}
          multiple
          onChange={onPick}
          disabled={running}
          className="sr-only"
          aria-describedby="letter-photos-hint"
        />
        <label
          htmlFor="letter-photos"
          className={`btn-secondary cursor-pointer ${running ? 'pointer-events-none opacity-60' : ''}`}
        >
          <Camera size={20} weight="duotone" aria-hidden="true" /> {t('upload.choose')}
        </label>
        <p id="letter-photos-hint" className="field-hint">
          {t('upload.hint')}
        </p>
      </div>

      {problems.length > 0 && (
        <Notice tone="error">
          <ul className="list-disc pl-5">
            {problems.map((p) => (
              <li key={p}>{p}</li>
            ))}
          </ul>
        </Notice>
      )}

      {items.length > 0 && (
        <section aria-labelledby="selected-title" className="space-y-3">
          <h2 id="selected-title" className="text-xl font-semibold">
            {t('upload.selected')}
          </h2>
          <p role="status" className="text-ink-soft">
            {running
              ? t('upload.progress', {
                  done: Math.min(done + 1, items.length),
                  total: items.length,
                })
              : ''}
          </p>
          <ul className="grid gap-3 sm:grid-cols-2">
            {items.map((item) => (
              <li key={item.id} className="card flex items-center gap-3 p-3">
                <img
                  src={item.preview}
                  alt=""
                  className="h-16 w-16 shrink-0 rounded-lg object-cover"
                />
                <div className="min-w-0 flex-1">
                  <p className="truncate font-semibold">{item.file.name}</p>
                  <progress
                    className="mt-1 h-2 w-full accent-pine"
                    max={1}
                    value={item.progress}
                    aria-label={item.file.name}
                  />
                  <p
                    className={`text-sm ${item.state === 'failed' ? 'font-semibold text-berry-700' : 'text-ink-soft'}`}
                  >
                    {t(`upload.${item.state}`)}
                    {item.error ? `: ${item.error}` : ''}
                  </p>
                </div>
                {item.state !== 'uploading' && item.state !== 'done' && !running && (
                  <button
                    type="button"
                    className="btn-quiet"
                    onClick={() => remove(item)}
                    aria-label={t('upload.remove', { name: item.file.name })}
                  >
                    <X size={20} weight="bold" aria-hidden="true" />
                  </button>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}

      {allDone ? (
        <div className="card space-y-3 border-pine/30 bg-pine-50" role="status">
          <h2 className="text-xl font-semibold">{t('upload.allDoneTitle')}</h2>
          <p>{__LOCAL_DEV__ ? t('local.uploadDoneText') : t('upload.allDoneText')}</p>
          <div className="flex flex-wrap gap-3">
            <Link to="/ngo/wishes?status=PendingReview" className="btn-primary">
              {t('upload.toReview')}
            </Link>
            <button
              type="button"
              className="btn-secondary"
              onClick={() => inputRef.current?.click()}
            >
              {t('upload.more')}
            </button>
          </div>
        </div>
      ) : (
        (pending > 0 || failed > 0) && (
          <button type="button" className="btn-primary" onClick={start} disabled={running}>
            {failed > 0 && pending === 0
              ? t('upload.retryFailed')
              : t('upload.start', { count: pending + failed })}
          </button>
        )
      )}
    </section>
  );
}
