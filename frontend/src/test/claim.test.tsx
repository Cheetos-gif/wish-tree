import { screen, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { openWish } from './fixtures';
import { apiError, makeSession, renderApp } from './render';

const claimResult = {
  data: {
    wish: { ...openWish, status: 'Claimed' },
    dropOff: { ngoName: 'Demo Shelter', city: 'Siliguri', address: '1 Sample Road, Siliguri' },
    dropOffAvailable: true,
    emailSent: true,
  },
};

describe('claiming a wish', () => {
  it('asks to confirm, sends the token, then shows where to send the gift', async () => {
    const { user, calls } = renderApp('/wishes/w1', {
      session: makeSession('donor'),
      routes: {
        'GET /wishes/:wishId': () => ({ data: openWish }),
        'POST /wishes/:wishId/claim': () => claimResult,
      },
    });

    await user.click(await screen.findByRole('button', { name: "I'll grant this wish" }));
    // The confirmation step takes focus, so screen reader users hear it.
    expect(screen.getByRole('heading', { name: 'Ready to grant this wish?' })).toHaveFocus();
    expect(calls.some((c) => c.method === 'POST')).toBe(false);

    await user.click(screen.getByRole('button', { name: "Yes, I'll grant it" }));

    expect(
      await screen.findByRole('heading', { level: 1, name: 'Thank you! This wish is yours' }),
    ).toBeInTheDocument();
    expect(screen.getByText('1 Sample Road, Siliguri')).toBeInTheDocument();
    const claim = calls.find((c) => c.method === 'POST' && c.path === '/wishes/w1/claim');
    expect(claim?.auth).toBe('token-donor');
  });

  it('lets the donor back out without claiming', async () => {
    const { user, calls } = renderApp('/wishes/w1', {
      session: makeSession('donor'),
      routes: { 'GET /wishes/:wishId': () => ({ data: openWish }) },
    });
    await user.click(await screen.findByRole('button', { name: "I'll grant this wish" }));
    await user.click(screen.getByRole('button', { name: 'Not now' }));
    expect(screen.getByRole('button', { name: "I'll grant this wish" })).toBeInTheDocument();
    expect(calls.filter((c) => c.method === 'POST')).toHaveLength(0);
  });

  it('explains kindly when someone else claimed it first', async () => {
    const { user } = renderApp('/wishes/w1', {
      session: makeSession('donor'),
      routes: {
        'GET /wishes/:wishId': () => ({ data: openWish }),
        'POST /wishes/:wishId/claim': () => apiError(409, 'conflict'),
      },
    });
    await user.click(await screen.findByRole('button', { name: "I'll grant this wish" }));
    await user.click(screen.getByRole('button', { name: "Yes, I'll grant it" }));
    expect(await screen.findByText(/Someone else granted this wish/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'See more wishes' })).toHaveAttribute('href', '/');
  });

  it('asks a signed-out visitor to sign in and come back', async () => {
    renderApp('/wishes/w1', {
      routes: { 'GET /wishes/:wishId': () => ({ data: openWish }) },
    });
    const link = await screen.findByRole('link', { name: 'Sign in to grant this wish' });
    expect(link).toHaveAttribute('href', `/sign-in?next=${encodeURIComponent('/wishes/w1')}`);
  });

  it('does not offer a claim on a wish that is already granted', async () => {
    renderApp('/wishes/w1', {
      session: makeSession('donor'),
      routes: { 'GET /wishes/:wishId': () => ({ data: { ...openWish, status: 'Claimed' } }) },
    });
    expect(await screen.findByText('This wish has already been granted.')).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: "I'll grant this wish" })).toBeNull(),
    );
  });
});
