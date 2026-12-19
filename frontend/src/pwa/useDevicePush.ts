import { useCallback, useEffect, useState } from 'react';
import { useApi } from '../api/ApiProvider';
import type { ApiClient } from '../api/client';
import { call, callEmpty } from '../api/errors';
import { useAuth } from '../auth/AuthProvider';
import {
  browserSubscription,
  readRecord,
  subscribeBrowser,
  subscriptionInput,
  unsubscribeBrowser,
  writeRecord,
  type DeviceRecord,
  type PushKind,
  type PushLanguage,
} from './push';

/**
 * Turns push off on this device: removes the server's copy (when the account is still signed
 * in), then the browser's subscription. Used by the switch and by sign-out.
 */
export async function forgetDevicePush(api: ApiClient): Promise<void> {
  const record = readRecord();
  writeRecord(null);
  if (record) {
    await callEmpty(
      api.DELETE('/push/subscriptions/{subscriptionId}', {
        params: { path: { subscriptionId: record.subscriptionId } },
      }),
    ).catch(() => undefined); // the push service's "gone" answer cleans up later
  }
  await unsubscribeBrowser();
}

/**
 * The push state of this device for the signed-in account. `on` means this account turned
 * push on here and the browser still has the subscription.
 */
export function useDevicePush() {
  const api = useApi();
  const { session } = useAuth();
  const owner = session?.sub;
  const [record, setRecord] = useState<DeviceRecord | null>(null);
  const [checked, setChecked] = useState(false);

  useEffect(() => {
    let live = true;
    const r = readRecord();
    browserSubscription()
      .catch(() => null)
      .then((sub) => {
        if (!live) return;
        setRecord(r && sub && r.owner === owner ? r : null);
        setChecked(true);
      });
    return () => {
      live = false;
    };
  }, [owner]);

  const save = useCallback(
    async (publicKey: string, kinds: PushKind[], language: PushLanguage) => {
      if (!owner) throw new Error('Not signed in');
      const sub = await subscribeBrowser(publicKey);
      const r = await call(
        api.PUT('/push/subscriptions', { body: subscriptionInput(sub.toJSON(), kinds, language) }),
      );
      const next: DeviceRecord = {
        owner,
        subscriptionId: r.data.subscriptionId,
        kinds: r.data.kinds,
        language: r.data.language,
      };
      writeRecord(next);
      setRecord(next);
    },
    [api, owner],
  );

  const turnOff = useCallback(async () => {
    await forgetDevicePush(api);
    setRecord(null);
  }, [api]);

  const sendTest = useCallback(() => callEmpty(api.POST('/push/test')), [api]);

  return { checked, on: record !== null, record, save, turnOff, sendTest };
}

/**
 * Another account signed in on a device where someone else turned push on: drop that
 * browser subscription, so the first account's notifications stop arriving here.
 */
export function useForeignPushGuard() {
  const { status, session } = useAuth();
  const sub = session?.sub;
  useEffect(() => {
    if (status !== 'signedIn' || !sub) return;
    const r = readRecord();
    if (r && r.owner !== sub) {
      writeRecord(null);
      void unsubscribeBrowser();
    }
  }, [status, sub]);
}
