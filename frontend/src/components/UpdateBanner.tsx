import { useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';
import { applyUpdate, updateReady } from '../pwa/register';

/** "New version available": the waiting service worker takes over when the user agrees. */
export default function UpdateBanner() {
  const { t } = useTranslation();
  const ready = useSyncExternalStore(updateReady.subscribe, updateReady.get);
  if (!ready) return null;
  return (
    <div
      role="status"
      className="border-t border-marigold-700/30 bg-marigold-50 px-4 py-3 text-ink"
    >
      <div className="mx-auto flex max-w-5xl flex-wrap items-center gap-3">
        <p className="mr-auto">{t('pwa.updateText')}</p>
        <button type="button" className="btn-secondary" onClick={applyUpdate}>
          {t('pwa.updateButton')}
        </button>
      </div>
    </div>
  );
}
