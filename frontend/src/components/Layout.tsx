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
import giftLine from '../assets/brand/gift-line.png';
import Decor from './Decor';
import Logo from './Logo';
import LanguageSwitch from './LanguageSwitch';
import OfflineBanner from './OfflineBanner';
import UpdateBanner from './UpdateBanner';
import { Loading } from './States';

const navClass = ({ isActive }: { isActive: boolean }) =>
  `inline-flex min-h-tap items-center whitespace-nowrap rounded-full border px-3 font-semibold ${
    isActive ? 'border-line bg-card text-ink' : 'border-transparent text-ink-soft hover:bg-card'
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
  const { pathname } = useLocation();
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
      <div className="flex min-h-screen flex-col overflow-x-clip">
        <a
          href="#main"
          className="sr-only focus:not-sr-only focus:absolute focus:left-4 focus:top-4 focus:z-50 focus:rounded-xl focus:bg-card focus:px-4 focus:py-3 focus:shadow"
        >
          {t('common.skipToContent')}
        </a>
        <header>
          <div className="mx-auto flex max-w-7xl flex-wrap items-center gap-3 px-5 py-2 sm:px-6">
            <Link
              to="/"
              aria-label={t('common.appName')}
              className="mr-auto inline-flex min-h-tap min-w-tap items-center"
            >
              <Logo />
            </Link>
            <LanguageSwitch />
            {status === 'signedIn' ? (
              <button type="button" className="btn-quiet" onClick={onSignOut}>
                {t('nav.signOut')}
              </button>
            ) : (
              // A compact pill, about 32px tall, inside a 44px click area.
              <NavLink to="/sign-in" className="group inline-flex min-h-tap items-center">
                {({ isActive }) => (
                  <span
                    className={`rounded-full px-3.5 py-1.5 text-sm font-medium text-white transition-colors sm:px-4 ${
                      isActive ? 'bg-berry-800' : 'bg-berry-700 group-hover:bg-berry-800'
                    }`}
                  >
                    {t('nav.signIn')}
                  </span>
                )}
              </NavLink>
            )}
          </div>
          {member && (
            <nav
              aria-label={t('nav.main')}
              className="mx-auto max-w-7xl overflow-x-auto px-2 pb-2 sm:px-4"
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
          )}
          <div className="mx-auto max-w-7xl px-5 sm:px-6">
            <div className="border-b border-line" />
          </div>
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
          className="relative isolate mx-auto w-full max-w-7xl flex-1 px-5 py-6 sm:px-6 sm:py-8"
        >
          <Decor belowMascot={pathname === '/'} />
          <Suspense fallback={<Loading />}>
            <Outlet />
          </Suspense>
        </main>
        <footer className="mt-8 text-center text-sm text-ink-soft">
          {/* The row of gifts, repeated side by side across the full width and standing on the
              footer's top line. The image is 1000 x 389, so it is drawn at the strip's height.
              Decoration. */}
          <div className="border-b border-line">
            <div
              aria-hidden="true"
              className="h-[130px] bg-[length:auto_100%] bg-[position:center_bottom] bg-repeat-x opacity-40 sm:h-[170px]"
              style={{ backgroundImage: `url(${giftLine})` }}
            />
          </div>
          <div className="mx-auto max-w-7xl px-5 py-6 sm:px-6">
            <p>{t('common.tagline')}</p>
            {session?.email && (
              <p className="mt-1">{t('nav.signedInAs', { email: session.email })}</p>
            )}
          </div>
        </footer>
      </div>
      {/* After the page, held at the bottom of the screen: the install offer comes late (when the
        browser decides the app can be installed), and in the header it would push the page down. */}
      <InstallBanner />
    </>
  );
}
