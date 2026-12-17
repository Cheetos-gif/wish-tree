import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { cdnImageUrl } from '../lib/urls';

/** A redacted image from our CDN. Any other URL is not shown. */
export default function WishImage({
  src,
  alt,
  className = '',
}: {
  src?: string;
  alt: string;
  className?: string;
}) {
  const { t } = useTranslation();
  const [failed, setFailed] = useState(false);
  const safe = cdnImageUrl(src);
  if (!safe || failed) {
    return (
      <div
        className={`flex items-center justify-center bg-marigold-50 p-4 text-center text-ink-soft ${className}`}
      >
        <span className="font-wish text-2xl">{t('wish.noImage')}</span>
      </div>
    );
  }
  return (
    <img
      src={safe}
      alt={alt}
      loading="lazy"
      decoding="async"
      referrerPolicy="no-referrer"
      onError={() => setFailed(true)}
      className={`bg-marigold-50 object-cover ${className}`}
    />
  );
}
