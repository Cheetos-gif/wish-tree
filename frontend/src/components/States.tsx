import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { errorKey } from '../api/errors';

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

export function ErrorState({ error, onRetry }: { error: unknown; onRetry?: () => void }) {
  const { t } = useTranslation();
  return (
    <div role="alert" className="card border-berry-700/30 bg-berry-50">
      <p className="font-semibold text-ink">{t(errorKey(error))}</p>
      {onRetry && (
        <button type="button" className="btn-secondary mt-4" onClick={onRetry}>
          {t('common.retry')}
        </button>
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
      <span aria-hidden="true" className="text-4xl">
        🌱
      </span>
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
