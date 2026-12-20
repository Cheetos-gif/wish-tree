import {
  CheckCircle,
  Gift,
  Hourglass,
  Package,
  Prohibit,
  Sparkle,
  type Icon,
} from '@phosphor-icons/react';
import type { ApiWishStatus } from '@wish-tree/shared';
import { useTranslation } from 'react-i18next';

// Rejected uses ink-soft, not the lighter ink-muted of the design: ink-muted is 3.1:1 on sunken,
// under the 4.5:1 that text needs.
const looks: Record<ApiWishStatus, { glyph: Icon; className: string }> = {
  PendingReview: { glyph: Hourglass, className: 'bg-sunken text-ink-soft' },
  Open: { glyph: Sparkle, className: 'bg-marigold-50 text-marigold-800' },
  Claimed: { glyph: Gift, className: 'bg-berry-50 text-berry-800' },
  GiftReceived: { glyph: Package, className: 'bg-sky-50 text-sky-800' },
  Delivered: { glyph: CheckCircle, className: 'bg-pine-50 text-pine-800' },
  Rejected: { glyph: Prohibit, className: 'bg-sunken text-ink-soft' },
};

export default function StatusBadge({ status }: { status: ApiWishStatus }) {
  const { t } = useTranslation();
  const { glyph: Glyph, className } = looks[status];
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-[13px] font-semibold ${className}`}
    >
      <Glyph size={16} weight="duotone" aria-hidden="true" />
      {t(`status.${status}`)}
    </span>
  );
}
