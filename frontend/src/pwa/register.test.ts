import { afterEach, describe, expect, it, vi } from 'vitest';
import { whenFirstScreenSettled } from './register';

function fakeBusy(initial: boolean) {
  let value = initial;
  const listeners = new Set<() => void>();
  return {
    now: () => value,
    subscribe: (fn: () => void) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    set(next: boolean) {
      value = next;
      for (const fn of listeners) fn();
    },
  };
}

afterEach(() => vi.useRealTimers());

describe('registering the service worker after the first screen', () => {
  it('waits for the API calls of the first screen, then runs once', async () => {
    vi.useFakeTimers();
    const run = vi.fn();
    const busy = fakeBusy(true);
    whenFirstScreenSettled(run, busy);
    await vi.advanceTimersByTimeAsync(1000);
    expect(run).not.toHaveBeenCalled();

    busy.set(false);
    await vi.advanceTimersByTimeAsync(2100);
    expect(run).toHaveBeenCalledOnce();

    busy.set(true);
    busy.set(false);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(run).toHaveBeenCalledOnce();
  });

  it('registers anyway when a call never finishes', async () => {
    vi.useFakeTimers();
    const run = vi.fn();
    whenFirstScreenSettled(run, fakeBusy(true));
    await vi.advanceTimersByTimeAsync(10_000);
    expect(run).toHaveBeenCalledOnce();
  });
});
