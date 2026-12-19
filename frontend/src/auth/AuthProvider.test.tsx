import { act, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { makeSession, fakeAuth } from '../test/render';
import { AuthProvider, useAuth } from './AuthProvider';
import type { Session } from './types';

function Who() {
  const { status, session } = useAuth();
  return <p>{status === 'signedIn' ? session?.email : status}</p>;
}

describe('AuthProvider', () => {
  it('follows session changes from a service that publishes them', async () => {
    let publish: (s: Session | null) => void = () => {};
    const unsubscribe = vi.fn();
    const service = {
      ...fakeAuth(makeSession('donor')),
      subscribe: vi.fn((l: (s: Session | null) => void) => {
        publish = l;
        return unsubscribe;
      }),
    };
    const view = render(
      <AuthProvider service={service}>
        <Who />
      </AuthProvider>,
    );
    expect(await screen.findByText('donor@example.com')).toBeInTheDocument();
    act(() => publish(null));
    expect(screen.getByText('signedOut')).toBeInTheDocument();
    view.unmount();
    expect(unsubscribe).toHaveBeenCalled();
  });

  it('works with a service that has no subscribe', async () => {
    render(
      <AuthProvider service={fakeAuth(null)}>
        <Who />
      </AuthProvider>,
    );
    expect(await screen.findByText('signedOut')).toBeInTheDocument();
  });
});
