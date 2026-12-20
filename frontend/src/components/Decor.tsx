import type { CSSProperties } from 'react';

/**
 * Faint sparkles, gifts and bows scattered behind every page, mostly toward the screen edges.
 * Decoration only: aria-hidden, ignores the pointer, sits behind the content (cards are opaque,
 * so they cover it), and is clipped to the screen. The parent must be `relative isolate`, and
 * its page must clip sideways overflow (Layout does: `overflow-x-clip`). The contrast audit
 * hides `.decor` (e2e/contrast.mjs), as it does the watermark. Inline SVG, so the Content
 * Security Policy's missing `data:` in img-src is no issue.
 *
 * One tile of items is repeated down the page, every other one mirrored, so a long page keeps
 * the same light scatter. On the home page the tiles start below the mascot, which has none.
 */

type Kind = 'sparkle' | 'gift' | 'bow';

const FILL = {
  berry: 'fill-berry/[.14]',
  pine: 'fill-pine/10',
  gold: 'fill-marigold/20',
} as const;

interface Item {
  kind: Kind;
  color: keyof typeof FILL;
  /** From the left edge, in percent of the screen width. */
  x: number;
  /** From the top of the tile, in rem. */
  y: number;
  /** Width in rem. */
  w: number;
  rot?: number;
  /** Phones only get the items that are not marked: the screen has little spare edge. */
  wide?: true;
}

const TILE_REM = 48;
const TILES = 4;

const ITEMS: Item[] = [
  { kind: 'gift', color: 'berry', x: 2, y: 4, w: 3.5, rot: -12 },
  { kind: 'sparkle', color: 'gold', x: 93, y: 3, w: 2.25 },
  { kind: 'bow', color: 'berry', x: 89, y: 11, w: 3.25, rot: 12, wide: true },
  { kind: 'sparkle', color: 'pine', x: 6, y: 13, w: 1.75, wide: true },
  { kind: 'gift', color: 'gold', x: 91, y: 20, w: 3.25, rot: 10 },
  { kind: 'sparkle', color: 'berry', x: 3, y: 24, w: 2.25 },
  { kind: 'gift', color: 'pine', x: 4, y: 31, w: 3, rot: 8, wide: true },
  { kind: 'sparkle', color: 'gold', x: 94, y: 29, w: 2.5 },
  { kind: 'bow', color: 'berry', x: 7, y: 38, w: 3.25, rot: -10 },
  { kind: 'sparkle', color: 'pine', x: 92, y: 38, w: 1.75, wide: true },
  { kind: 'gift', color: 'berry', x: 92, y: 43, w: 3.25, rot: -8 },
  { kind: 'sparkle', color: 'gold', x: 13, y: 44, w: 2, wide: true },
];

function Shape({
  kind,
  className,
  style,
}: {
  kind: Kind;
  className: string;
  style: CSSProperties;
}) {
  switch (kind) {
    case 'sparkle':
      return (
        <svg viewBox="0 0 24 24" className={className} style={style}>
          <path d="M12 0Q13 11 24 12Q13 13 12 24Q11 13 0 12Q11 11 12 0Z" />
        </svg>
      );
    case 'gift':
      return (
        <svg viewBox="0 0 32 32" className={className} style={style}>
          <path d="M16 11C10 1 3 3 5 8c1 3 8 3 11 3Zm0 0C22 1 29 3 27 8c-1 3-8 3-11 3Z" />
          <rect x="3" y="11" width="26" height="6" rx="1.5" />
          <path d="M5 19h22v10a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2Z" />
        </svg>
      );
    case 'bow':
      return (
        <svg viewBox="0 0 40 26" className={className} style={style}>
          <path d="M20 12C13 0 1 1 2 9c1 9 13 7 18 3Zm0 0C27 0 39 1 38 9c-1 9-13 7-18 3Z" />
          <path d="M17 14 11 25h6l4-9ZM23 14l6 11h-6l-4-9Z" />
          <circle cx="20" cy="12" r="4.5" />
        </svg>
      );
  }
}

export default function Decor({ belowMascot = false }: { belowMascot?: boolean }) {
  return (
    <div
      aria-hidden="true"
      className={`decor pointer-events-none absolute bottom-0 left-1/2 -z-10 w-screen -translate-x-1/2 overflow-hidden ${
        belowMascot ? 'top-[20rem]' : 'top-0'
      }`}
    >
      {Array.from({ length: TILES }, (_, tile) => (
        <div
          key={tile}
          className={`relative ${tile % 2 ? '-scale-x-100' : ''}`}
          style={{ height: `${TILE_REM}rem` }}
        >
          {ITEMS.map((it, i) => (
            <Shape
              key={i}
              kind={it.kind}
              className={`absolute ${FILL[it.color]} ${it.wide ? 'hidden sm:block' : ''}`}
              style={{
                left: `${it.x}%`,
                top: `${it.y}rem`,
                width: `${it.w}rem`,
                transform: `rotate(${it.rot ?? 0}deg)`,
              }}
            />
          ))}
        </div>
      ))}
    </div>
  );
}

const HERO: {
  kind: Kind;
  color: keyof typeof FILL;
  x: number;
  y: number;
  w: number;
  rot: number;
}[] = [
  { kind: 'gift', color: 'berry', x: 84, y: 2, w: 5, rot: 12 },
  { kind: 'bow', color: 'gold', x: 44, y: -8, w: 4, rot: -8 },
  { kind: 'gift', color: 'pine', x: 58, y: 78, w: 4.5, rot: -10 },
  { kind: 'gift', color: 'gold', x: 6, y: 84, w: 4, rot: 8 },
  { kind: 'sparkle', color: 'berry', x: 92, y: 62, w: 2.5, rot: 0 },
  { kind: 'sparkle', color: 'gold', x: 20, y: -4, w: 2.25, rot: 0 },
];

/**
 * A few gifts, a bow and sparkles behind the hero text of the home page, a little larger than
 * the page-wide scatter so the text sits on them. Wide screens only. The parent must be
 * `relative isolate`. Hidden from the contrast audit like the rest (`.decor`).
 */
export function HeroDecor() {
  return (
    <div
      aria-hidden="true"
      className="decor pointer-events-none absolute -inset-x-6 -inset-y-8 -z-10 hidden lg:block"
    >
      {HERO.map((it, i) => (
        <Shape
          key={i}
          kind={it.kind}
          className={`absolute ${FILL[it.color]}`}
          style={{
            left: `${it.x}%`,
            top: `${it.y}%`,
            width: `${it.w}rem`,
            transform: `rotate(${it.rot}deg)`,
          }}
        />
      ))}
    </div>
  );
}
