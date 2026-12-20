import { ArrowRight, Gift } from '@phosphor-icons/react';
import type { PublicWish } from '@wish-tree/shared';
import type { CSSProperties } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import lights from '../assets/brand/lights.png';
import { formatPrice } from '../lib/format';
import Postmark from './Postmark';
import RibbonBow from './RibbonBow';
import StatusBadge from './StatusBadge';
import WishImage from './WishImage';

/** The link covers the whole card, so the card is one target. It is named by the wish itself. */
const COVER =
  "after:absolute after:inset-0 after:rounded-postcard after:content-[''] focus:outline-none focus-visible:after:outline focus-visible:after:outline-[3px] focus-visible:after:outline-pine";

/**
 * One wish on the board, as a postcard: the wish on ruled lines, with a stamp (the child's age)
 * and a postmark (city and date) on the right. Each card is tilted a little, from -1 to 1
 * degree, chosen from its id so it stays the same; it straightens on hover and focus, and stays
 * straight when the visitor prefers reduced motion.
 */
export default function WishCard({ wish }: { wish: PublicWish }) {
  const { t, i18n } = useTranslation();
  const price = formatPrice(wish.giftPrice, i18n.language);
  const tilt = (([...wish.wishId].reduce((n, c) => n + c.charCodeAt(0), 0) % 5) - 2) / 2;
  const to = `/wishes/${wish.wishId}`;
  return (
    <article
      style={{ '--tilt': `${tilt}deg` } as CSSProperties}
      className="relative flex h-full rotate-[var(--tilt)] flex-col gap-3 rounded-postcard border border-line bg-card px-4 pb-4 pt-10 shadow-postcard transition-transform focus-within:rotate-0 hover:rotate-0 motion-reduce:rotate-0 motion-reduce:transition-none"
    >
      {/* A short string of fairy lights along the top-left corner. The image has blank margin:
          its string starts about 23px down at this width, so it is lifted by that much. */}
      <img
        src={lights}
        alt=""
        width={368}
        height={275}
        className="pointer-events-none absolute -top-[23px] left-2 w-24 max-w-none"
      />
      {wish.status === 'Claimed' && (
        <RibbonBow className="absolute -top-3.5 left-1/2 -translate-x-1/2" />
      )}
      <div className="flex flex-1 gap-3">
        <div className="min-w-0 basis-[60%] space-y-2">
          {wish.wishText.trim() ? (
            <h3 className="ruled font-wish text-[22px] leading-[30px] text-ink">
              <Link to={to} className={COVER}>
                {wish.wishText}
              </Link>
            </h3>
          ) : (
            // A wish with no text: the letter itself stands in, and names the link.
            <Link to={to} className={COVER}>
              <WishImage
                src={wish.redactedImageUrl}
                alt={t('wish.letterAlt')}
                className="h-32 w-full rounded-postcard border border-line"
              />
            </Link>
          )}
          {(wish.giftIdea || price) && (
            <p className="flex flex-wrap items-center gap-x-1.5 text-sm">
              <Gift size={20} weight="duotone" aria-hidden="true" className="text-pine" />
              {wish.giftIdea && <span className="font-semibold">{wish.giftIdea}</span>}
              {price && (
                <span className="font-semibold text-berry-700">
                  {t('common.aboutPrice', { price })}
                </span>
              )}
            </p>
          )}
        </div>
        <div className="flex basis-[40%] flex-col items-center gap-3 border-l border-line pl-3">
          {wish.childAge !== undefined && (
            <div className="stamp">{t('common.age', { count: wish.childAge })}</div>
          )}
          <Postmark city={wish.city} createdAt={wish.createdAt} />
        </div>
      </div>
      <div className="flex items-center justify-between gap-2">
        <StatusBadge status={wish.status} />
        <span
          aria-hidden="true"
          className="inline-flex items-center gap-1 font-semibold text-berry-700"
        >
          {t('wish.see')} <ArrowRight size={18} weight="bold" />
        </span>
      </div>
    </article>
  );
}
