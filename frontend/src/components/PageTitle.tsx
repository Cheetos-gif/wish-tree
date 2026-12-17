import { useEffect, useRef } from 'react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

let firstRender = true;

/**
 * The page's h1. Sets the document title and, after client-side navigation, moves focus to
 * the heading so screen reader users hear the new page.
 */
export default function PageTitle({ children, title }: { children: ReactNode; title: string }) {
  const ref = useRef<HTMLHeadingElement>(null);
  const { t } = useTranslation();
  const appName = t('common.appName');

  useEffect(() => {
    document.title = `${title} · ${appName}`;
  }, [title, appName]);

  useEffect(() => {
    if (firstRender) {
      firstRender = false;
      return;
    }
    ref.current?.focus({ preventScroll: false });
  }, []);

  return (
    <h1
      ref={ref}
      tabIndex={-1}
      className="text-3xl font-bold leading-tight focus:outline-none sm:text-4xl"
    >
      {children}
    </h1>
  );
}
