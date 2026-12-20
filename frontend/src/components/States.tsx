import { Plant } from '@phosphor-icons/react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { errorKey, isFailure } from '../api/errors';

export function Loading({ label }: { label?: string }) {
  const { t } = useTranslation();
  return (
    <div role="status" className="flex items-center gap-3 py-10 text-ink-soft">
      <span
        aria-hidden="true"
        className="h-6 w-6 rounded-full border-4 border-marigold/40 border-t-marigold motion-safe:animate-spin"
      />
      <span>{label ?? t('common.loading')}</span>
    </div>
  );
}

/**
 * A failed load. "Try again" only helps when the fault may pass. For 403 and 404 it never
 * will, so those get a link to somewhere that works instead: `back`, or the wish board.
 */
export function ErrorState({
  error,
  onRetry,
  back,
}: {
  error: unknown;
  onRetry?: () => void;
  back?: { to: string; label: string };
}) {
  const { t } = useTranslation();
  const hopeless = isFailure(error, 'forbidden') || isFailure(error, 'not_found');
  return (
    <div role="alert" className="card border-berry-700/30 bg-berry-50">
      <p className="font-semibold text-ink">{t(errorKey(error))}</p>
      {hopeless ? (
        <Link to={back?.to ?? '/'} className="btn-secondary mt-4">
          {back?.label ?? t('access.goHome')}
        </Link>
      ) : (
        onRetry && (
          <button type="button" className="btn-secondary mt-4" onClick={onRetry}>
            {t('common.retry')}
          </button>
        )
      )}
    </div>
  );
}

export function EmptyState({
  title,
  children,
  action,
}: {
  title: string;
  children?: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className="card flex flex-col items-start gap-3 text-left">
      <Plant size={32} weight="duotone" aria-hidden="true" className="text-pine" />
      <h2 className="text-xl font-semibold">{title}</h2>
      {children && <p className="text-ink-soft">{children}</p>}
      {action}
    </div>
  );
}

/** A polite, visible message after an action (saved, published, ...). */
export function Notice({
  tone = 'success',
  children,
}: {
  tone?: 'success' | 'warning' | 'error';
  children: ReactNode;
}) {
  const styles = {
    success: 'border-pine/30 bg-pine-50',
    warning: 'border-marigold-700/30 bg-marigold-50',
    error: 'border-berry-700/30 bg-berry-50',
  }[tone];
  return (
    <div role={tone === 'error' ? 'alert' : 'status'} className={`rounded-xl border p-4 ${styles}`}>
      {children}
    </div>
  );
}
