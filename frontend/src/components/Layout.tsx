import { Suspense } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, NavLink, Outlet, useNavigate } from 'react-router-dom';
import { useAuth } from '../auth/AuthProvider';
import LanguageSwitch from './LanguageSwitch';
import { Loading } from './States';

const navClass = ({ isActive }: { isActive: boolean }) =>
  `inline-flex min-h-tap items-center whitespace-nowrap rounded-xl px-3 font-semibold ${
    isActive ? 'bg-pine-50 text-pine-800 underline underline-offset-4' : 'text-ink hover:bg-pine-50'
  }`;

export default function Layout() {
  const { t } = useTranslation();
  const { status, session, hasGroup, signOut } = useAuth();
  const navigate = useNavigate();

  const onSignOut = async () => {
    await signOut();
    navigate('/');
  };

  return (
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
            <Link to="/sign-in" className="btn-quiet">
              {t('nav.signIn')}
            </Link>
          )}
        </div>
        <nav
          aria-label={t('nav.main')}
          className="mx-auto max-w-5xl overflow-x-auto px-2 pb-2 sm:px-4"
        >
          <ul className="flex gap-1">
            <li>
              <NavLink to="/" end className={navClass}>
                {t('nav.board')}
              </NavLink>
            </li>
            {hasGroup('donor') && (
              <li>
                <NavLink to="/my-wishes" className={navClass}>
                  {t('nav.myWishes')}
                </NavLink>
              </li>
            )}
            {hasGroup('ngo') && (
              <>
                <li>
                  <NavLink to="/ngo" end className={navClass}>
                    {t('nav.dashboard')}
                  </NavLink>
                </li>
                <li>
                  <NavLink to="/ngo/upload" className={navClass}>
                    {t('nav.upload')}
                  </NavLink>
                </li>
                <li>
                  <NavLink to="/ngo/wishes" className={navClass}>
                    {t('nav.letters')}
                  </NavLink>
                </li>
                <li>
                  <NavLink to="/ngo/profile" className={navClass}>
                    {t('nav.profile')}
                  </NavLink>
                </li>
              </>
            )}
          </ul>
        </nav>
        {__LOCAL_DEV__ && (
          <p className="border-t border-marigold-700/30 bg-marigold-50 px-4 py-2 text-center text-sm text-ink">
            {t('local.banner')}
          </p>
        )}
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
        {session?.email && <p className="mt-1">{t('nav.signedInAs', { email: session.email })}</p>}
      </footer>
    </div>
  );
}
