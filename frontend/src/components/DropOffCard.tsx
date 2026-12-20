import { Gift } from '@phosphor-icons/react';
import type { DropOff } from '@wish-tree/shared';

/**
 * Where to send the gift, as a postcard. The heading (the title the page passes) is the small
 * Courier label; the NGO name is the big line.
 */
export default function DropOffCard({ dropOff, title }: { dropOff: DropOff; title: string }) {
  return (
    <section
      aria-label={title}
      className="flex gap-4 rounded-postcard border border-line bg-card p-4 shadow-postcard"
    >
      <div className="min-w-0 flex-1 space-y-1">
        <h2 className="post-label text-ink-soft">{title}</h2>
        <p className="font-heading text-xl font-semibold">{dropOff.ngoName}</p>
        <address className="whitespace-pre-line not-italic">{dropOff.address}</address>
        <p>{dropOff.city}</p>
      </div>
      <div className="stamp self-start">
        <Gift size={28} weight="duotone" aria-hidden="true" />
      </div>
    </section>
  );
}
