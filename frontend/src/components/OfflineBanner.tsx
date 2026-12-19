import { useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';

function subscribe(onChange: () => void) {
  window.addEventListener('online', onChange);
  window.addEventListener('offline', onChange);
  return () => {
    window.removeEventListener('online', onChange);
    window.removeEventListener('offline', onChange);
  };
}

const isOffline = () => !navigator.onLine;

/** Says plainly that the device is offline, instead of leaving only failed loads. */
export default function OfflineBanner() {
  const { t } = useTranslation();
  const offline = useSyncExternalStore(subscribe, isOffline);
  if (!offline) return null;
  return (
    <p
      role="status"
      className="border-t border-berry-700/30 bg-berry-50 px-4 py-2 text-center text-ink"
    >
      {t('pwa.offline')}
    </p>
  );
}
