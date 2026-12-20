import { Gift } from '@phosphor-icons/react';
import type { PublicWish } from '@wish-tree/shared';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { formatPrice } from '../lib/format';
import WishImage from './WishImage';

/** One wish on the board. The whole card is one link, named by the wish itself. */
export default function WishCard({ wish }: { wish: PublicWish }) {
  const { t, i18n } = useTranslation();
  const price = formatPrice(wish.giftPrice, i18n.language);
  return (
    <article className="card relative flex h-full flex-col gap-3 p-0 transition-shadow focus-within:shadow-md hover:shadow-md">
      <WishImage src={wish.redactedImageUrl} alt="" className="h-44 w-full rounded-t-2xl" />
      <div className="flex flex-1 flex-col gap-2 px-5 pb-5">
        <h3 className="font-wish text-3xl leading-tight text-ink">
          <Link
            to={`/wishes/${wish.wishId}`}
            className="after:absolute after:inset-0 after:rounded-2xl after:content-[''] focus:outline-none focus-visible:after:outline focus-visible:after:outline-[3px] focus-visible:after:outline-pine"
          >
            {wish.wishText}
          </Link>
        </h3>
        <p className="text-ink-soft">
          {[
            wish.childAge !== undefined ? t('common.age', { count: wish.childAge }) : null,
            wish.city,
          ]
            .filter(Boolean)
            .join(' · ')}
        </p>
        <div className="mt-auto flex flex-wrap items-center justify-between gap-2 pt-2">
          {wish.giftIdea && (
            <span className="inline-flex items-center gap-1.5 font-semibold">
              <Gift size={20} weight="duotone" aria-hidden="true" /> {wish.giftIdea}
            </span>
          )}
          {price && (
            <span className="font-semibold text-berry-700">
              {t('common.aboutPrice', { price })}
            </span>
          )}
        </div>
      </div>
    </article>
  );
}
