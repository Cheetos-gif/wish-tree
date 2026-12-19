import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { errorKey, isFailure } from '../api/errors';
import { usePushConfig } from '../api/hooks';
import { useAuth } from '../auth/AuthProvider';
import PageTitle from '../components/PageTitle';
import { ErrorState, Loading, Notice } from '../components/States';
import {
  kindsFor,
  PushSetupError,
  pushSupport,
  type PushKind,
  type PushLanguage,
} from '../pwa/push';
import { useDevicePush } from '../pwa/useDevicePush';

type Problem = 'denied' | 'noWorker' | 'failed' | 'tooMany' | 'pickOne' | null;

function problemOf(e: unknown): Problem | 'api' {
  if (e instanceof PushSetupError) return e.reason;
  if (isFailure(e, 'conflict')) return 'tooMany';
  return 'api';
}

/** Push notifications for this device: a switch, the kinds to send, and a test. Route: /notifications */
export default function NotificationSettings() {
  const { t, i18n } = useTranslation();
  const { session } = useAuth();
  const config = usePushConfig();
  const device = useDevicePush();
  const allowed = kindsFor(session?.groups ?? [], session?.ngoId);
  const [kinds, setKinds] = useState<PushKind[]>(allowed);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Problem>(null);
  const [apiError, setApiError] = useState<unknown>(null);
  const [note, setNote] = useState<'saved' | 'testSent' | null>(null);
  const [support, setSupport] = useState(() => pushSupport());
  const language: PushLanguage = i18n.language === 'hi' ? 'hi' : 'en';
  const synced = useRef(false);

  // Show what this device already has.
  useEffect(() => {
    if (device.record && !synced.current) {
      synced.current = true;
      setKinds(device.record.kinds.filter((k) => allowed.includes(k)));
    }
  }, [device.record, allowed]);

  const run = async (job: () => Promise<void>, done: 'saved' | 'testSent' | null) => {
    setBusy(true);
    setProblem(null);
    setApiError(null);
    setNote(null);
    try {
      await job();
      setNote(done);
    } catch (e) {
      const p = problemOf(e);
      if (p === 'api') setApiError(e);
      else setProblem(p);
    } finally {
      setSupport(pushSupport());
      setBusy(false);
    }
  };

  const publicKey = config.data?.publicKey ?? '';
  const save = (next: PushKind[]) => run(() => device.save(publicKey, next, language), 'saved');

  // Notifications follow the site language: resend it when the user switches.
  const { on, record, save: saveDevice } = device;
  useEffect(() => {
    if (on && record && record.language !== language && publicKey)
      void saveDevice(publicKey, record.kinds, language).catch(() => undefined);
  }, [on, record, language, publicKey, saveDevice]);

  const title = t('push.title');
  const header = (
    <>
      <PageTitle title={title}>{title}</PageTitle>
      <p className="text-ink-soft">{t('push.intro')}</p>
    </>
  );

  if (config.isPending || !device.checked) return <Loading />;
  if (config.isError) return <ErrorState error={config.error} onRetry={() => config.refetch()} />;

  let blocker: string | null = null;
  if (!config.data.enabled || !publicKey) blocker = t('push.off');
  else if (support === 'unsupported') blocker = t('push.unsupported');
  else if (support === 'needsInstall') blocker = t('push.needsInstall');
  if (blocker)
    return (
      <section className="max-w-xl space-y-6">
        {header}
        <Notice tone="warning">{blocker}</Notice>
      </section>
    );

  const toggle = () => {
    if (device.on) void run(device.turnOff, null);
    else if (kinds.length === 0) setProblem('pickOne');
    else void save(kinds);
  };

  const changeKind = (k: PushKind, checked: boolean) => {
    const next = checked ? [...kinds, k] : kinds.filter((x) => x !== k);
    setKinds(next);
    setNote(null);
    setProblem(null);
    if (!device.on) return;
    if (next.length === 0) setProblem('pickOne');
    else void save(next);
  };

  return (
    <section className="max-w-xl space-y-6">
      {header}
      <div className="card space-y-5">
        <div className="flex items-start justify-between gap-4">
          <div>
            <p id="push-switch-label" className="font-semibold">
              {t('push.switchLabel')}
            </p>
            <p id="push-switch-state" className="text-sm text-ink-soft">
              {device.on ? t('push.onText') : t('push.offText')}
            </p>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={device.on}
            aria-labelledby="push-switch-label"
            aria-describedby="push-switch-state"
            disabled={busy}
            onClick={toggle}
            className={`relative inline-flex h-11 w-20 shrink-0 items-center rounded-full border-2 border-pine p-1 ${
              device.on ? 'bg-pine' : 'bg-card'
            }`}
          >
            <span
              aria-hidden="true"
              className={`h-8 w-8 rounded-full motion-safe:transition-transform ${
                device.on ? 'translate-x-9 bg-white' : 'bg-pine'
              }`}
            />
          </button>
        </div>

        <fieldset className="space-y-2">
          <legend className="field-label">{t('push.kindsLegend')}</legend>
          {allowed.map((k) => (
            <label key={k} className="flex min-h-tap items-center gap-3">
              <input
                type="checkbox"
                className="h-5 w-5 accent-pine"
                checked={kinds.includes(k)}
                disabled={busy}
                onChange={(e) => changeKind(k, e.target.checked)}
              />
              <span>{t(`push.${k}`)}</span>
            </label>
          ))}
        </fieldset>

        <p className="text-sm text-ink-soft">{t('push.language')}</p>
        <p className="text-sm text-ink-soft">{t('push.privacy')}</p>
        <p className="text-sm text-ink-soft">{t('push.needsInstall')}</p>

        {device.on && (
          <button
            type="button"
            className="btn-secondary"
            disabled={busy}
            onClick={() => void run(device.sendTest, 'testSent')}
          >
            {t('push.test')}
          </button>
        )}
      </div>

      {(problem || support === 'denied') && (
        <Notice tone="error">{t(`push.${problem ?? 'denied'}`)}</Notice>
      )}
      {apiError !== null && <Notice tone="error">{t(errorKey(apiError))}</Notice>}
      {note && <Notice>{t(`push.${note}`)}</Notice>}
    </section>
  );
}
