import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { cdnImageUrl } from '../lib/urls';

/**
 * A redacted image from our CDN. Any other URL is not shown. By default the image fills its
 * box and may be cropped (`fit="cover"`, for cards and thumbnails); `fit="contain"` always
 * shows the whole picture, for places where staff must check every edge.
 */
export default function WishImage({
  src,
  alt,
  className = '',
  fit = 'cover',
}: {
  src?: string;
  alt: string;
  className?: string;
  fit?: 'cover' | 'contain';
}) {
  const { t } = useTranslation();
  const [failed, setFailed] = useState(false);
  const safe = cdnImageUrl(src);
  if (!safe || failed) {
    return (
      <div
        className={`flex items-center justify-center bg-marigold-50 p-4 text-center text-ink-soft ${className}`}
      >
        <span className="font-wish text-[22px] leading-[30px]">{t('wish.noImage')}</span>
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
      className={`bg-marigold-50 ${fit === 'contain' ? 'object-contain' : 'object-cover'} ${className}`}
    />
  );
}
