import { LockSimple } from '@phosphor-icons/react';
import { useState } from 'react';
import type { FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router-dom';
import { useWishBoard, type BoardFilters } from '../api/hooks';
import sparkles from '../assets/brand/sparkles.png';
import { TextField } from '../components/Field';
import Mascot from '../components/Mascot';
import PageTitle from '../components/PageTitle';
import { EmptyState, ErrorState, Loading } from '../components/States';
import WishCard from '../components/WishCard';

const PRICE_BANDS = {
  any: {},
  under500: { maxPrice: 500 },
  from500to1000: { minPrice: 500, maxPrice: 1000 },
  over1000: { minPrice: 1000 },
} as const satisfies Record<string, BoardFilters>;
type Band = keyof typeof PRICE_BANDS;
const isBand = (v: string | null): v is Band => v !== null && v in PRICE_BANDS;

/** Public board of open wishes, filtered by city and price. Route: / */
export default function WishBoard() {
  const { t } = useTranslation();
  const [params, setParams] = useSearchParams();
  const city = params.get('city')?.trim() ?? '';
  const rawBand = params.get('price');
  const band: Band = isBand(rawBand) ? rawBand : 'any';
  const [cityInput, setCityInput] = useState(city);
  const [bandInput, setBandInput] = useState<Band>(band);

  const filters: BoardFilters = { ...(city ? { city } : {}), ...PRICE_BANDS[band] };
  const q = useWishBoard(filters);
  const wishes = q.data?.pages.flatMap((p) => p.data) ?? [];
  const filtered = Boolean(city) || band !== 'any';

  const apply = (e: FormEvent) => {
    e.preventDefault();
    const next = new URLSearchParams();
    if (cityInput.trim()) next.set('city', cityInput.trim());
    if (bandInput !== 'any') next.set('price', bandInput);
    setParams(next);
  };
  const clear = () => {
    setCityInput('');
    setBandInput('any');
    setParams(new URLSearchParams());
  };

  return (
    <section className="watermark space-y-6">
      <Mascot className="-mx-5 -mt-6 sm:-mx-6 sm:-mt-8" />
      <div className="space-y-3">
        <div className="max-w-[240px] sm:max-w-none">
          <PageTitle title={t('board.title')}>{t('board.title')}</PageTitle>
        </div>
        <p className="max-w-prose">{t('board.intro')}</p>
        <p className="flex items-center gap-1.5 text-[13px] font-semibold text-ink-soft">
          <LockSimple size={16} weight="duotone" aria-hidden="true" /> {t('common.privacyNote')}
        </p>
      </div>

      <form
        onSubmit={apply}
        className="space-y-4 rounded-xl border border-dashed border-marigold bg-marigold-50 p-3"
        aria-label={t('board.filters')}
        role="search"
      >
        <div className="grid gap-4 sm:grid-cols-2">
          <TextField
            label={t('board.city')}
            hint={t('board.cityHint')}
            value={cityInput}
            onChange={(e) => setCityInput(e.target.value)}
            autoComplete="address-level2"
            maxLength={100}
          />
          <fieldset>
            <legend className="field-label">{t('board.price')}</legend>
            <div className="mt-2 flex flex-wrap gap-2">
              {(Object.keys(PRICE_BANDS) as Band[]).map((b) => (
                <label
                  key={b}
                  className={`inline-flex min-h-tap cursor-pointer items-center rounded-full border px-4 font-semibold has-[:focus-visible]:outline has-[:focus-visible]:outline-[3px] has-[:focus-visible]:outline-pine ${
                    bandInput === b ? 'border-ink bg-ink text-paper' : 'border-line bg-card'
                  }`}
                >
                  <input
                    type="radio"
                    name="price"
                    value={b}
                    checked={bandInput === b}
                    onChange={() => setBandInput(b)}
                    className="sr-only"
                  />
                  {b === 'any' ? t('board.anyPrice') : t(`board.${b}`)}
                </label>
              ))}
            </div>
          </fieldset>
        </div>
        <div className="flex flex-wrap gap-3">
          <button type="submit" className="btn-primary">
            {t('board.apply')}
          </button>
          {filtered && (
            <button type="button" className="btn-quiet" onClick={clear}>
              {t('board.clear')}
            </button>
          )}
        </div>
      </form>

      <div className="relative min-h-[120px] overflow-hidden rounded-xl bg-pine py-5 pl-24 pr-5 text-white">
        <img
          src={sparkles}
          alt=""
          width={228}
          height={208}
          className="absolute left-2 top-1 w-20"
        />
        <p className="font-heading text-lg font-semibold">{t('board.bannerTitle')}</p>
        <p className="mt-1 text-sm text-pine-50">{t('board.bannerText')}</p>
      </div>

      <section aria-labelledby="results-title" className="space-y-4">
        <h2 id="results-title" className="sr-only">
          {t('board.results')}
        </h2>
        {q.isPending ? (
          <Loading />
        ) : q.isError ? (
          <ErrorState error={q.error} onRetry={() => q.refetch()} />
        ) : wishes.length === 0 ? (
          <EmptyState
            title={t('board.emptyTitle')}
            action={
              filtered ? (
                <button type="button" className="btn-secondary" onClick={clear}>
                  {t('board.clear')}
                </button>
              ) : undefined
            }
          >
            {t('board.emptyText')}
          </EmptyState>
        ) : (
          <>
            <ul className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {wishes.map((w) => (
                <li key={w.wishId}>
                  <WishCard wish={w} />
                </li>
              ))}
            </ul>
            {q.hasNextPage && (
              <button
                type="button"
                className="btn-secondary"
                onClick={() => q.fetchNextPage()}
                disabled={q.isFetchingNextPage}
              >
                {q.isFetchingNextPage ? t('common.loading') : t('common.showMore')}
              </button>
            )}
          </>
        )}
      </section>
    </section>
  );
}
