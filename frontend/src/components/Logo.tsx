import { useTranslation } from 'react-i18next';
import tree from '../assets/brand/tree.png?no-inline';

/**
 * The wordmark: the app name with the tree standing between its two words ("Wish [tree] Tree").
 * The name is split at its first space, in English and in Hindi. The tree is 48 x 84 and drawn
 * at 44px tall or less, so it stays sharp on a 1x screen. `?no-inline`: at 3 kB Vite would turn
 * it into a data: URL, and the site's Content Security Policy has no `data:` in img-src.
 */
export default function Logo() {
  const { t } = useTranslation();
  const name = t('common.appName');
  const space = name.indexOf(' ');
  const [first, second] = space < 0 ? [name, ''] : [name.slice(0, space), name.slice(space + 1)];
  return (
    <span aria-hidden="true" className="inline-flex items-end font-heading leading-none">
      <span className="pb-1 text-xl font-medium text-ink sm:text-[26px]">{first}</span>
      {second && (
        <>
          <img
            src={tree}
            alt=""
            width={48}
            height={84}
            className="mx-0.5 h-[52px] w-auto translate-y-1.5 sm:h-[60px]"
          />
          <span className="pb-1 text-xl font-medium text-ink sm:text-[26px]">{second}</span>
        </>
      )}
    </span>
  );
}
