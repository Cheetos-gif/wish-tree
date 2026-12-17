import type { ApiWishStatus } from '@wish-tree/shared';
import { useTranslation } from 'react-i18next';

const styles: Record<ApiWishStatus, string> = {
  PendingReview: 'bg-marigold-50 text-marigold-700 border-marigold-700/30',
  Open: 'bg-marigold-50 text-marigold-700 border-marigold-700/30',
  Claimed: 'bg-berry-50 text-berry-700 border-berry-700/30',
  GiftReceived: 'bg-pine-50 text-pine-800 border-pine/30',
  Delivered: 'bg-pine-50 text-pine-800 border-pine/30',
  Rejected: 'bg-ink/5 text-ink-soft border-ink/20',
};

export default function StatusBadge({ status }: { status: ApiWishStatus }) {
  const { t } = useTranslation();
  return (
    <span
      className={`inline-flex items-center rounded-full border px-3 py-1 text-sm font-semibold ${styles[status]}`}
    >
      {t(`status.${status}`)}
    </span>
  );
}
