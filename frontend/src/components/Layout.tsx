import { Suspense, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, matchPath, NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { useApi } from '../api/ApiProvider';
import { usePushConfig } from '../api/hooks';
import { useAuth } from '../auth/AuthProvider';
import {
  forgetDevicePush,
  useForeignPushGuard,
  usePushMenuState,
  type PushMenuState,
} from '../pwa/useDevicePush';
import InstallBanner from './InstallBanner';
import LanguageSwitch from './LanguageSwitch';
import OfflineBanner from './OfflineBanner';
import UpdateBanner from './UpdateBanner';
import { Loading } from './States';

const navClass = ({ isActive }: { isActive: boolean }) =>
  `inline-flex min-h-tap items-center whitespace-nowrap rounded-xl px-3 font-semibold ${
    isActive ? 'bg-pine-50 text-pine-800 underline underline-offset-4' : 'text-ink hover:bg-pine-50'
  }`;

/**
 * One main-navigation tab. It is current on its own page and on the pages that belong to it
 * (a wish's page belongs to "Wishes"), and says so to screen readers with aria-current.
 */
function NavTab({
  to,
  paths = [to],
  badge,
  children,
}: {
  to: string;
  /** Route patterns, matched whole, for which this tab is current. */
  paths?: string[];
  /** A short state after the label, read as part of the link's name. */
  badge?: ReactNode;
  children: string;
}) {
  const { pathname } = useLocation();
  const current = paths.some((path) => matchPath(path, pathname));
  return (
    <Link
      to={to}
      aria-current={current ? 'page' : undefined}
      className={navClass({ isActive: current })}
    >
      {children}
      {badge && <> {badge}</>}
    </Link>
  );
}

const pushBadgeClass: Record<PushMenuState, string> = {
  on: 'bg-pine-800 text-paper',
  off: 'border border-ink/30 text-ink',
  blocked: 'bg-berry-50 text-berry-800',
};

const pushBadgeKey = {
  on: 'nav.notificationsOn',
  off: 'nav.notificationsOff',
  blocked: 'nav.notificationsBlocked',
} as const;

/** The Notifications tab, with whether this device gets them: On, Off or Blocked. */
function NotificationsTab() {
  const { t } = useTranslation();
  const state = usePushMenuState();
  return (
    <NavTab
      to="/notifications"
      badge={
        <span
          data-state={state}
          className={`ml-1.5 inline-block rounded-full px-2 py-0.5 text-xs font-semibold no-underline ${pushBadgeClass[state]}`}
        >
          {t(pushBadgeKey[state])}
        </span>
      }
    >
      {t('nav.notifications')}
    </NavTab>
  );
}

export default function Layout() {
  const { t } = useTranslation();
  const { status, session, hasGroup, signOut } = useAuth();
  const navigate = useNavigate();
  const api = useApi();
  const member = hasGroup('donor') || hasGroup('ngo');
  const push = usePushConfig(member);
  useForeignPushGuard();

  const onSignOut = async () => {
    // While still signed in, so the server forgets this device too.
    await forgetDevicePush(api);
    await signOut();
    navigate('/');
  };

  return (
    <>
      <div className="flex min-h-screen flex-col">
        <a
          href="#main"
          className="sr-only focus:not-sr-only focus:absolute focus:left-4 focus:top-4 focus:z-50 focus:rounded-xl focus:bg-card focus:px-4 focus:py-3 focus:shadow"
        >
          {t('common.skipToContent')}
        </a>
        <header className="border-b border-ink/10 bg-card">
          <div className="mx-auto flex max-w-5xl flex-wrap items-center gap-3 px-4 py-3 sm:px-6">
            <Link
              to="/"
              className="mr-auto inline-flex min-h-tap items-center gap-2 font-heading text-2xl font-bold text-pine"
            >
              <span aria-hidden="true">🌳</span>
              {t('common.appName')}
            </Link>
            <LanguageSwitch />
            {status === 'signedIn' ? (
              <button type="button" className="btn-quiet" onClick={onSignOut}>
                {t('nav.signOut')}
              </button>
            ) : (
              <NavLink
                to="/sign-in"
                className={({ isActive }) =>
                  isActive ? 'btn-quiet bg-pine-50 text-pine-800' : 'btn-quiet'
                }
              >
                {t('nav.signIn')}
              </NavLink>
            )}
          </div>
          <nav
            aria-label={t('nav.main')}
            className="mx-auto max-w-5xl overflow-x-auto px-2 pb-2 sm:px-4"
          >
            <ul className="flex gap-1">
              <li>
                <NavTab to="/" paths={['/', '/wishes/:wishId']}>
                  {t('nav.board')}
                </NavTab>
              </li>
              {hasGroup('donor') && (
                <li>
                  <NavTab
                    to="/my-wishes"
                    paths={['/my-wishes', '/wishes/:wishId/claimed', '/wishes/:wishId/status']}
                  >
                    {t('nav.myWishes')}
                  </NavTab>
                </li>
              )}
              {hasGroup('ngo') && (
                <>
                  <li>
                    <NavTab to="/ngo">{t('nav.dashboard')}</NavTab>
                  </li>
                  <li>
                    <NavTab to="/ngo/upload">{t('nav.upload')}</NavTab>
                  </li>
                  <li>
                    <NavTab to="/ngo/wishes" paths={['/ngo/wishes/*']}>
                      {t('nav.letters')}
                    </NavTab>
                  </li>
                  <li>
                    <NavTab to="/ngo/profile">{t('nav.profile')}</NavTab>
                  </li>
                </>
              )}
              {member && push.data?.enabled && (
                <li>
                  <NotificationsTab />
                </li>
              )}
            </ul>
          </nav>
          {__LOCAL_DEV__ && (
            <p className="border-t border-marigold-700/30 bg-marigold-50 px-4 py-2 text-center text-sm text-ink">
              {t('local.banner')}
            </p>
          )}
          <OfflineBanner />
          <UpdateBanner />
        </header>
        <main
          id="main"
          tabIndex={-1}
          className="mx-auto w-full max-w-5xl flex-1 px-4 py-6 sm:px-6 sm:py-8"
        >
          <Suspense fallback={<Loading />}>
            <Outlet />
          </Suspense>
        </main>
        <footer className="border-t border-ink/10 px-4 py-6 text-center text-sm text-ink-soft">
          <p>{t('common.tagline')}</p>
          {session?.email && (
            <p className="mt-1">{t('nav.signedInAs', { email: session.email })}</p>
          )}
        </footer>
      </div>
      {/* After the page, held at the bottom of the screen: the install offer comes late (when the
        browser decides the app can be installed), and in the header it would push the page down. */}
      <InstallBanner />
    </>
  );
}
