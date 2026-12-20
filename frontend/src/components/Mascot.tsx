import mascot from '../assets/brand/mascot-peek.svg';

/**
 * A kid peeking over an airmail stripe, holding a postcard. Decoration only.
 *
 * `mascot-peek.svg` is the Figma export without its stripe: the stripe is the `airmail` class,
 * drawn behind the art and across the whole width, so it also runs past the art on a wide screen.
 * The art is 402 x 449 and is cropped to the 402 x 246 that holds the kid and the postcard, from
 * y = 72. The stripe sits at 234 to 248 in the file: 65.85% down the crop and 5.69% tall.
 *
 * The art is a background image, not an <img>: an <img> 449px tall, even clipped, still reaches
 * over the text around it, and the contrast audit then skips that text.
 *
 * Put it in a full-width parent, or give it negative side margins to escape the page gutter.
 */
export default function Mascot({ className = '' }: { className?: string }) {
  return (
    <div aria-hidden="true" className={`relative ${className}`}>
      <div className="airmail absolute inset-x-0 top-[65.85%] h-[5.69%] lg:[mask-image:linear-gradient(to_right,transparent,#000_14%,#000_86%,transparent)]" />
      <div
        className="relative mx-auto aspect-[402/246] w-full max-w-[520px] bg-[length:100%_auto] bg-[position:0_35.47%] bg-no-repeat"
        style={{ backgroundImage: `url(${mascot})` }}
      />
    </div>
  );
}
