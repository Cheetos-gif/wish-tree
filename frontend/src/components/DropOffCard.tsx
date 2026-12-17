import type { DropOff } from '@wish-tree/shared';

export default function DropOffCard({ dropOff, title }: { dropOff: DropOff; title: string }) {
  return (
    <section aria-label={title} className="card space-y-1 border-pine/30 bg-pine-50">
      <h2 className="text-xl font-semibold">{title}</h2>
      <p className="font-semibold">{dropOff.ngoName}</p>
      <address className="whitespace-pre-line not-italic">{dropOff.address}</address>
      <p>{dropOff.city}</p>
    </section>
  );
}
