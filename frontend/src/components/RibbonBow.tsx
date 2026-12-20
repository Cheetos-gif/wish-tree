/** A small berry bow on the top edge of a postcard whose wish a donor has claimed. Decoration. */
export default function RibbonBow({ className = '' }: { className?: string }) {
  return (
    <svg aria-hidden="true" viewBox="0 0 40 26" className={`h-6 w-9 ${className}`}>
      <path d="M20 12C13 0 1 1 2 9c1 9 13 7 18 3Z" className="fill-berry" />
      <path d="M20 12C27 0 39 1 38 9c-1 9-13 7-18 3Z" className="fill-berry" />
      <path d="M17 14 11 25h6l4-9ZM23 14l6 11h-6l-4-9Z" className="fill-berry-800" />
      <circle cx="20" cy="12" r="4.5" className="fill-berry-700" />
    </svg>
  );
}
