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

/** A matchMedia that can say the page is in an installed app window, and change that. */
function fakeDisplayMode(standalone: boolean) {
  const listeners = new Set<() => void>();
  vi.stubGlobal(
    'matchMedia',
    vi.fn((query: string) => ({
      media: query,
      get matches() {
        return query === '(display-mode: standalone)' && standalone;
      },
      addEventListener: (_: string, l: () => void) => listeners.add(l),
      removeEventListener: (_: string, l: () => void) => listeners.delete(l),
    })),
  );
  return {
    set(next: boolean) {
      standalone = next;
      listeners.forEach((l) => l());
    },
  };
}

const desktopChrome =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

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

  it('shows nothing on desktop Chrome until the browser fires beforeinstallprompt', () => {
    vi.stubGlobal('navigator', { ...navigator, userAgent: desktopChrome, platform: 'MacIntel' });
    act(() => resetInstallForTests());
    render(<InstallBanner />);
    expect(screen.queryByRole('region')).toBeNull();
    act(() => {
      window.dispatchEvent(installEvent('accepted'));
    });
    expect(screen.getByRole('button', { name: 'Install' })).toBeInTheDocument();
  });

  it('shows nothing inside the installed app, even if the event fires', () => {
    fakeDisplayMode(true);
    act(() => resetInstallForTests());
    render(<InstallBanner />);
    act(() => {
      window.dispatchEvent(installEvent('accepted'));
    });
    expect(screen.queryByRole('region')).toBeNull();
  });

  it('shows no iOS steps when opened from the Home Screen', () => {
    vi.stubGlobal('navigator', {
      ...navigator,
      userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)',
      standalone: true,
    });
    act(() => resetInstallForTests());
    render(<InstallBanner />);
    expect(screen.queryByRole('region')).toBeNull();
  });

  it('goes away when the tab moves into the installed app window', () => {
    const mode = fakeDisplayMode(false);
    captureInstallPrompt();
    render(<InstallBanner />);
    act(() => {
      window.dispatchEvent(installEvent('accepted'));
    });
    expect(screen.getByRole('button', { name: 'Install' })).toBeInTheDocument();
    act(() => mode.set(true));
    expect(screen.queryByRole('region')).toBeNull();
  });

  it('goes away once the app is installed', () => {
    render(<InstallBanner />);
    act(() => {
      window.dispatchEvent(installEvent('accepted'));
    });
    expect(screen.getByRole('region')).toBeInTheDocument();
    act(() => {
      window.dispatchEvent(new Event('appinstalled'));
    });
    expect(screen.queryByRole('region')).toBeNull();
  });
});
