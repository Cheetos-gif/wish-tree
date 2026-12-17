import { Link, Outlet } from 'react-router-dom';

export default function Layout() {
  return (
    <div className="min-h-screen">
      <header className="flex items-center justify-between border-b border-ink/10 px-6 py-4">
        <Link to="/" className="font-heading text-2xl font-bold text-pine">
          Wish Tree
        </Link>
        {/* TODO: nav links + auth state (sign in / sign out) */}
        <Link to="/sign-in" className="text-sm text-ink/70 hover:text-ink">
          Sign in
        </Link>
      </header>
      <main className="mx-auto max-w-5xl px-6 py-8">
        <Outlet />
      </main>
    </div>
  );
}
