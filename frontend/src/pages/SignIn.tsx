import { useState } from 'react';
import type { ChangeEvent, FormEvent, ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useAuth } from '../auth/AuthProvider';
import { authErrorKind, type AuthAction, type Session, type SignInResult } from '../auth/types';
import { TextField } from '../components/Field';
import PageTitle from '../components/PageTitle';
import { Notice } from '../components/States';
import { safeNextPath } from '../lib/urls';

type Step = 'signIn' | 'signUp' | 'confirm' | 'newPassword' | 'mfa' | 'forgot' | 'reset';

/** Sign in, sign up and password reset for donors and NGO staff. Route: /sign-in */
export default function SignIn() {
  const { t } = useTranslation();
  const { service, setSession } = useAuth();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const [step, setStep] = useState<Step>('signIn');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [name, setName] = useState('');
  const [code, setCode] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);

  /**
   * Moves to another form, which starts clean: what was typed on the last one is dropped, so a
   * password never shows up on a form it was not typed into (a shared device would show it to
   * the next person). `keep` is what the same person's next step needs: the email to reset a
   * password or confirm an account, and the password too where confirming signs them in.
   */
  const go = (
    next: Step,
    message: string | null = null,
    keep: 'nothing' | 'email' | 'emailAndPassword' = 'nothing',
  ) => {
    setStep(next);
    setError(null);
    setInfo(message);
    setCode('');
    if (keep === 'nothing') {
      setEmail('');
      setName('');
    }
    if (keep !== 'emailAndPassword') setPassword('');
  };

  const finish = (session: Session) => {
    setSession(session);
    const next = safeNextPath(params.get('next'));
    navigate(next ?? (session.groups.includes('ngo') ? '/ngo' : '/'), { replace: true });
  };

  const handleResult = async (r: SignInResult) => {
    if (r.kind === 'done') return finish(r.session);
    if (r.kind === 'newPasswordRequired') return go('newPassword', null, 'email');
    if (r.kind === 'mfaRequired') return go('mfa', null, 'email');
    await service.resendCode(email).catch(() => undefined);
    go('confirm', t('auth.errors.notConfirmed'), 'emailAndPassword');
  };

  /** Runs one form's auth call. `action` names the call, so the error message fits the step. */
  const run = (action: AuthAction, work: () => Promise<void>) => async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setInfo(null);
    try {
      await work();
    } catch (err) {
      setError(t(`auth.errors.${authErrorKind(err, action)}`));
    } finally {
      setBusy(false);
    }
  };

  const passwordProps = {
    type: showPassword ? 'text' : 'password',
    value: password,
    onChange: (e: ChangeEvent<HTMLInputElement>) => setPassword(e.target.value),
    required: true,
  };
  const emailField = (
    <TextField
      label={t('auth.email')}
      type="email"
      autoComplete="email"
      inputMode="email"
      required
      value={email}
      onChange={(e) => setEmail(e.target.value)}
    />
  );
  const codeField = (
    <TextField
      label={t('auth.code')}
      inputMode="numeric"
      autoComplete="one-time-code"
      pattern="[0-9]*"
      maxLength={6}
      required
      value={code}
      onChange={(e) => setCode(e.target.value)}
    />
  );
  const showToggle = (
    <label className="flex min-h-tap items-center gap-3">
      <input
        type="checkbox"
        className="h-5 w-5 accent-pine"
        checked={showPassword}
        onChange={(e) => setShowPassword(e.target.checked)}
      />
      {t('auth.showPassword')}
    </label>
  );
  const submit = (label: string) => (
    <button type="submit" className="btn-primary w-full sm:w-auto" disabled={busy}>
      {busy ? t('auth.signingIn') : label}
    </button>
  );

  const screens: Record<
    Step,
    { title: string; intro?: string; body: ReactNode; onSubmit: (e: FormEvent) => void }
  > = {
    signIn: {
      title: t('auth.signInTitle'),
      intro: t('auth.signInIntro'),
      onSubmit: run('signIn', async () => handleResult(await service.signIn(email, password))),
      body: (
        <>
          {emailField}
          <TextField
            label={t('auth.password')}
            autoComplete="current-password"
            {...passwordProps}
          />
          {showToggle}
          {submit(t('auth.signIn'))}
          <div className="flex flex-col items-start gap-1 border-t border-ink/10 pt-4">
            <button type="button" className="btn-quiet" onClick={() => go('forgot', null, 'email')}>
              {t('auth.forgot')}
            </button>
            <p className="pt-2">{t('auth.newHere')}</p>
            <button type="button" className="btn-secondary" onClick={() => go('signUp')}>
              {t('auth.createAccount')}
            </button>
          </div>
        </>
      ),
    },
    signUp: {
      title: t('auth.signUpTitle'),
      intro: t('auth.signUpIntro'),
      onSubmit: run('signUp', async () => {
        await service.signUp(email, password, name);
        go('confirm', null, 'emailAndPassword');
      }),
      body: (
        <>
          <TextField
            label={t('auth.name')}
            autoComplete="name"
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
          {emailField}
          <TextField
            label={t('auth.password')}
            hint={t('auth.passwordHint')}
            autoComplete="new-password"
            minLength={10}
            {...passwordProps}
          />
          {showToggle}
          {submit(t('auth.signUp'))}
          <div className="border-t border-ink/10 pt-4">
            <p>{t('auth.haveAccount')}</p>
            <button type="button" className="btn-quiet" onClick={() => go('signIn')}>
              {t('auth.signIn')}
            </button>
          </div>
        </>
      ),
    },
    confirm: {
      title: t('auth.confirmTitle'),
      intro: t('auth.confirmIntro', { email }),
      onSubmit: run('confirmSignUp', async () => {
        await service.confirmSignUp(email, code);
        if (password) return handleResult(await service.signIn(email, password));
        go('signIn', t('auth.confirmed'), 'email');
      }),
      body: (
        <>
          {codeField}
          {submit(t('auth.confirm'))}
          <button
            type="button"
            className="btn-quiet"
            onClick={run('resendCode', async () => {
              await service.resendCode(email);
              setInfo(t('auth.resent'));
            })}
          >
            {t('auth.resend')}
          </button>
        </>
      ),
    },
    newPassword: {
      title: t('auth.newPasswordTitle'),
      intro: t('auth.newPasswordIntro'),
      onSubmit: run('completeNewPassword', async () =>
        handleResult(await service.completeNewPassword(password)),
      ),
      body: (
        <>
          <TextField
            label={t('auth.newPassword')}
            hint={t('auth.passwordHint')}
            autoComplete="new-password"
            minLength={10}
            {...passwordProps}
          />
          {showToggle}
          {submit(t('auth.setPassword'))}
        </>
      ),
    },
    mfa: {
      title: t('auth.mfaTitle'),
      intro: t('auth.mfaIntro'),
      onSubmit: run('sendMfaCode', async () => handleResult(await service.sendMfaCode(code))),
      body: (
        <>
          {codeField}
          {submit(t('auth.verify'))}
        </>
      ),
    },
    forgot: {
      title: t('auth.forgotTitle'),
      intro: t('auth.forgotIntro'),
      onSubmit: run('forgotPassword', async () => {
        await service.forgotPassword(email);
        go('reset', null, 'email');
      }),
      body: (
        <>
          {emailField}
          {submit(t('auth.sendCode'))}
          <button type="button" className="btn-quiet" onClick={() => go('signIn', null, 'email')}>
            {t('common.back')}
          </button>
        </>
      ),
    },
    reset: {
      title: t('auth.resetTitle'),
      intro: t('auth.resetIntro', { email }),
      onSubmit: run('confirmPassword', async () => {
        await service.confirmPassword(email, code, password);
        go('signIn', t('auth.resetDone'), 'email');
      }),
      body: (
        <>
          {codeField}
          <TextField
            label={t('auth.newPassword')}
            hint={t('auth.passwordHint')}
            autoComplete="new-password"
            minLength={10}
            {...passwordProps}
          />
          {showToggle}
          {submit(t('auth.setPassword'))}
        </>
      ),
    },
  };

  const screen = screens[step];
  return (
    <section className="mx-auto max-w-md space-y-5">
      <PageTitle key={step} title={screen.title}>
        {screen.title}
      </PageTitle>
      {screen.intro && <p className="text-ink-soft">{screen.intro}</p>}
      {info && <Notice>{info}</Notice>}
      {error && <Notice tone="error">{error}</Notice>}
      <form className="card space-y-5" onSubmit={screen.onSubmit} noValidate={false}>
        {screen.body}
      </form>
    </section>
  );
}
