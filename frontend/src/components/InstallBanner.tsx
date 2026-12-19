import { useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';
import { dismissInstall, installOffer, promptInstall } from '../pwa/install';

/**
 * Offers to install the app: the browser's own dialog where there is one, or the steps for
 * iOS, which has none. A dismissal is remembered.
 */
export default function InstallBanner() {
  const { t } = useTranslation();
  const offer = useSyncExternalStore(installOffer.subscribe, installOffer.get);
  if (offer === 'none') return null;
  const ios = offer === 'ios';
  return (
    <section
      aria-label={ios ? t('pwa.iosTitle') : t('pwa.installTitle')}
      className="sticky bottom-0 z-40 border-t border-pine/20 bg-pine-50 px-4 py-3"
    >
      <div className="mx-auto flex max-w-5xl flex-wrap items-center gap-3">
        <div className="mr-auto">
          <p className="font-semibold text-ink">
            {ios ? t('pwa.iosTitle') : t('pwa.installTitle')}
          </p>
          <p className="text-sm text-ink">{ios ? t('pwa.iosText') : t('pwa.installText')}</p>
        </div>
        {!ios && (
          <button type="button" className="btn-primary" onClick={() => void promptInstall()}>
            {t('pwa.install')}
          </button>
        )}
        <button type="button" className="btn-quiet" onClick={() => dismissInstall()}>
          {t('pwa.notNow')}
        </button>
      </div>
    </section>
  );
}
