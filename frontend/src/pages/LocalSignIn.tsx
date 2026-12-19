import { useState } from 'react';
import type { FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useAuth } from '../auth/AuthProvider';
import type { Session } from '../auth/types';
import PageTitle from '../components/PageTitle';
import { Notice } from '../components/States';
import { safeNextPath } from '../lib/urls';

/**
 * The local API's fixed sample accounts (backend/internal/localdev/session.go). Only the
 * offline dev server loads this page; builds keep the real SignIn.
 */
export const LOCAL_IDENTITIES = [
  { email: 'donor@local.test', label: 'donor1', kind: 'donor' },
  { email: 'donor2@local.test', label: 'donor2', kind: 'donor' },
  { email: 'ngo1@local.test', label: 'ngo1', kind: 'ngoStaff' },
  { email: 'ngo2@local.test', label: 'ngo2', kind: 'ngoStaff' },
  { email: 'ngo3@local.test', label: 'ngo3', kind: 'ngoStaff' },
] as const;

/** Sign in as a sample account on the offline stack. Route: /sign-in */
export default function LocalSignIn() {
  const { t } = useTranslation();
  const { service, setSession } = useAuth();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const [email, setEmail] = useState<string>(LOCAL_IDENTITIES[0].email);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);

  const finish = (session: Session) => {
    setSession(session);
    const next = safeNextPath(params.get('next'));
    navigate(next ?? (session.groups.includes('ngo') ? '/ngo' : '/'), { replace: true });
  };

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(false);
    try {
      // Local identities have no password.
      const r = await service.signIn(email, '');
      if (r.kind === 'done') return finish(r.session);
      setError(true);
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="mx-auto max-w-md space-y-5">
      <PageTitle title={t('local.signInTitle')}>{t('local.signInTitle')}</PageTitle>
      <p className="text-ink-soft">{t('local.signInIntro')}</p>
      <Notice tone="warning">
        <p>{t('local.notProduction')}</p>
      </Notice>
      {error && <Notice tone="error">{t('local.failed')}</Notice>}
      <form className="card space-y-5" onSubmit={onSubmit}>
        <fieldset>
          <legend className="text-lg font-semibold">{t('local.identityLegend')}</legend>
          <div className="mt-3 space-y-1">
            {LOCAL_IDENTITIES.map((id) => (
              <label key={id.email} className="flex min-h-tap items-center gap-3">
                <input
                  type="radio"
                  name="identity"
                  value={id.email}
                  checked={email === id.email}
                  onChange={() => setEmail(id.email)}
                  className="h-5 w-5 accent-pine"
                />
                <span>
                  <span className="block font-semibold">{t(`local.${id.label}`)}</span>
                  <span className="block text-sm text-ink-soft">
                    {t(`local.${id.kind}`)} · {id.email}
                  </span>
                </span>
              </label>
            ))}
          </div>
        </fieldset>
        <button type="submit" className="btn-primary w-full sm:w-auto" disabled={busy}>
          {busy ? t('auth.signingIn') : t('local.signIn')}
        </button>
      </form>
    </section>
  );
}
