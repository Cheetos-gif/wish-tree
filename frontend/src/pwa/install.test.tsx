import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import InstallBanner from '../components/InstallBanner';
import { captureInstallPrompt, resetInstallForTests } from './install';

function installEvent(outcome: 'accepted' | 'dismissed') {
  const e = new Event('beforeinstallprompt', { cancelable: true });
  return Object.assign(e, {
    prompt: vi.fn(async () => undefined),
    userChoice: Promise.resolve({ outcome }),
  });
}

captureInstallPrompt();

afterEach(() => {
  vi.unstubAllGlobals();
  act(() => resetInstallForTests());
});

describe('install banner', () => {
  it('shows nothing until the browser offers an install', () => {
    render(<InstallBanner />);
    expect(screen.queryByRole('region')).toBeNull();
  });

  it('shows the browser dialog from the Install button', async () => {
    const user = userEvent.setup();
    render(<InstallBanner />);
    const e = installEvent('accepted');
    act(() => {
      window.dispatchEvent(e);
    });
    expect(e.defaultPrevented).toBe(true);
    await user.click(screen.getByRole('button', { name: 'Install' }));
    expect(e.prompt).toHaveBeenCalledOnce();
    expect(screen.queryByRole('region')).toBeNull();
  });

  it('remembers Not now', async () => {
    const user = userEvent.setup();
    render(<InstallBanner />);
    act(() => {
      window.dispatchEvent(installEvent('accepted'));
    });
    await user.click(screen.getByRole('button', { name: 'Not now' }));
    expect(screen.queryByRole('region')).toBeNull();
    expect(localStorage.getItem('wishtree.installDismissed')).not.toBeNull();
    act(() => {
      window.dispatchEvent(installEvent('accepted'));
    });
    expect(screen.queryByRole('region')).toBeNull();
  });

  it('explains Add to Home Screen on iOS, which has no install dialog', () => {
    vi.stubGlobal('navigator', {
      ...navigator,
      userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)',
    });
    act(() => resetInstallForTests());
    render(<InstallBanner />);
    expect(
      screen.getByRole('region', { name: 'Add Wish Tree to your Home Screen' }),
    ).toHaveTextContent('Add to Home Screen');
    expect(screen.queryByRole('button', { name: 'Install' })).toBeNull();
  });
});
