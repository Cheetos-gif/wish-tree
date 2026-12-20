import { screen } from '@testing-library/react';
import type { UserEvent } from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { AuthService } from '../auth/types';
import { fakeAuth, makeSession, renderApp } from './render';

const EMAIL = 'asha@example.com';
const PASSWORD = 'S3cret!passw0rd';

const withAuth = (over: Partial<AuthService>): AuthService => ({ ...fakeAuth(null), ...over });

async function typeOnSignIn(user: UserEvent) {
  await user.type(await screen.findByLabelText('Email'), EMAIL);
  await user.type(screen.getByLabelText('Password'), PASSWORD);
}

describe('what the sign-in forms remember', () => {
  it('opens the sign-up form empty, whatever was typed on the sign-in form', async () => {
    const { user } = renderApp('/sign-in', { auth: fakeAuth(null) });
    await typeOnSignIn(user);
    await user.click(screen.getByRole('button', { name: 'Create a donor account' }));

    expect(await screen.findByLabelText('Your name')).toHaveValue('');
    expect(screen.getByLabelText('Email')).toHaveValue('');
    expect(screen.getByLabelText('Password')).toHaveValue('');
  });

  it('opens the sign-in form empty after sign-up details were typed', async () => {
    const { user } = renderApp('/sign-in', { auth: fakeAuth(null) });
    await user.click(await screen.findByRole('button', { name: 'Create a donor account' }));
    await user.type(await screen.findByLabelText('Your name'), 'Asha');
    await user.type(screen.getByLabelText('Email'), EMAIL);
    await user.type(screen.getByLabelText('Password'), PASSWORD);
    await user.click(screen.getByRole('button', { name: 'Sign in' }));

    expect(await screen.findByLabelText('Email')).toHaveValue('');
    expect(screen.getByLabelText('Password')).toHaveValue('');
  });

  it('keeps the email, but never the password, when the password is forgotten', async () => {
    const { user } = renderApp('/sign-in', { auth: fakeAuth(null) });
    await typeOnSignIn(user);
    await user.click(screen.getByRole('button', { name: 'Forgot your password?' }));

    expect(await screen.findByLabelText('Email')).toHaveValue(EMAIL);
    await user.click(screen.getByRole('button', { name: 'Back' }));
    expect(await screen.findByLabelText('Password')).toHaveValue('');
  });

  it('asks for a new password with an empty box, not the temporary one', async () => {
    const auth = withAuth({
      signIn: vi.fn(async () => ({ kind: 'newPasswordRequired' as const })),
    });
    const { user } = renderApp('/sign-in', { auth });
    await typeOnSignIn(user);
    await user.click(screen.getByRole('button', { name: 'Sign in' }));

    expect(await screen.findByLabelText('New password')).toHaveValue('');
  });

  it('still signs the person in after confirming a new account, using what they typed', async () => {
    const signIn = vi.fn(async () => ({ kind: 'done' as const, session: makeSession('donor') }));
    const auth = withAuth({
      signUp: vi.fn(async () => undefined),
      confirmSignUp: vi.fn(async () => undefined),
      signIn,
    });
    const { user } = renderApp('/sign-in', { auth });
    await user.click(await screen.findByRole('button', { name: 'Create a donor account' }));
    await user.type(await screen.findByLabelText('Your name'), 'Asha');
    await user.type(screen.getByLabelText('Email'), EMAIL);
    await user.type(screen.getByLabelText('Password'), PASSWORD);
    await user.click(screen.getByRole('button', { name: 'Create account' }));
    await user.type(await screen.findByLabelText('Code'), '123456');
    await user.click(screen.getByRole('button', { name: 'Confirm' }));

    await vi.waitFor(() => expect(signIn).toHaveBeenCalledWith(EMAIL, PASSWORD));
  });

  it('still signs in after confirming an account that was not confirmed yet', async () => {
    const signIn = vi
      .fn<AuthService['signIn']>()
      .mockResolvedValueOnce({ kind: 'notConfirmed' })
      .mockResolvedValueOnce({ kind: 'done', session: makeSession('donor') });
    const auth = withAuth({
      resendCode: vi.fn(async () => undefined),
      confirmSignUp: vi.fn(async () => undefined),
      signIn,
    });
    const { user } = renderApp('/sign-in', { auth });
    await typeOnSignIn(user);
    await user.click(screen.getByRole('button', { name: 'Sign in' }));
    await user.type(await screen.findByLabelText('Code'), '123456');
    await user.click(screen.getByRole('button', { name: 'Confirm' }));

    await vi.waitFor(() => expect(signIn).toHaveBeenLastCalledWith(EMAIL, PASSWORD));
  });
});

describe('password reset messages', () => {
  const cognitoError = (name: string) => Object.assign(new Error(name), { name, code: name });

  it('does not blame the password when the code cannot be sent', async () => {
    const auth = withAuth({
      forgotPassword: vi.fn(async () => {
        throw cognitoError('InvalidParameterException');
      }),
    });
    const { user } = renderApp('/sign-in', { auth });
    await user.click(await screen.findByRole('button', { name: 'Forgot your password?' }));
    await user.type(await screen.findByLabelText('Email'), EMAIL);
    await user.click(screen.getByRole('button', { name: 'Send code' }));

    expect(
      await screen.findByText(
        "We couldn't send a code to this email. Check the email and try again.",
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText(/password is too weak/)).not.toBeInTheDocument();
  });

  it('still says the password is too weak when a weak password is chosen at sign-up', async () => {
    const auth = withAuth({
      signUp: vi.fn(async () => {
        throw cognitoError('InvalidParameterException');
      }),
    });
    const { user } = renderApp('/sign-in', { auth });
    await user.click(await screen.findByRole('button', { name: 'Create a donor account' }));
    await user.type(await screen.findByLabelText('Your name'), 'Asha');
    await user.type(screen.getByLabelText('Email'), EMAIL);
    await user.type(screen.getByLabelText('Password'), PASSWORD);
    await user.click(screen.getByRole('button', { name: 'Create account' }));

    expect(
      await screen.findByText('This password is too weak. See the rules below the box.'),
    ).toBeInTheDocument();
  });
});
