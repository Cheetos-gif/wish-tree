import type { components } from '@wish-tree/shared';
import type { Group } from '../auth/types';
import { isIos, isStandalone } from './device';
import { createStore } from './store';

type Schemas = components['schemas'];
export type PushKind = Schemas['PushKind'];
export type PushLanguage = Schemas['PushLanguage'];
export type PushSubscriptionInput = Schemas['PushSubscriptionInput'];

/**
 * Browser side of Web Push. The API stores one subscription per browser and account; this
 * file asks for permission, subscribes, and remembers on this device which account turned
 * push on, so another account signing in here never gets the first one's notifications.
 */

/** unsupported: no Web Push here. needsInstall: iOS, which only delivers to an installed app. */
export type PushSupport = 'unsupported' | 'needsInstall' | NotificationPermission;

export function pushSupport(win: Window = window): PushSupport {
  const ok = 'serviceWorker' in win.navigator && 'PushManager' in win && 'Notification' in win;
  if (!ok)
    return isIos(win.navigator) && !isStandalone(win, win.navigator)
      ? 'needsInstall'
      : 'unsupported';
  return Notification.permission;
}

const KINDS: Record<Group, PushKind[]> = {
  ngo: ['letterReady', 'wishClaimed'],
  donor: ['giftReceived', 'delivered'],
};

/** The kinds a user may choose: NGO staff hear about letters and claims, donors about gifts. */
export function kindsFor(groups: readonly Group[], ngoId?: string): PushKind[] {
  return groups.flatMap((g) => (g === 'ngo' && !ngoId ? [] : KINDS[g]));
}

/** The VAPID public key (base64url) as the bytes PushManager.subscribe wants. */
export function keyBytes(base64url: string): Uint8Array<ArrayBuffer> {
  const b64 = base64url.replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4));
  const out = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

/** The request body for PUT /push/subscriptions. */
export function subscriptionInput(
  sub: PushSubscriptionJSON,
  kinds: PushKind[],
  language: PushLanguage,
): PushSubscriptionInput {
  const { endpoint, keys } = sub;
  if (!endpoint || !keys?.p256dh || !keys.auth) throw new Error('The browser gave no push keys');
  return { endpoint, keys: { p256dh: keys.p256dh, auth: keys.auth }, kinds, language };
}

/* ---------- which account this device's subscription belongs to ---------- */

const RECORD_KEY = 'wishtree.push';

export interface DeviceRecord {
  /** The Cognito sub of the account that turned push on here. */
  owner: string;
  subscriptionId: string;
  kinds: PushKind[];
  language: PushLanguage;
}

export function readRecord(): DeviceRecord | null {
  try {
    const raw = localStorage.getItem(RECORD_KEY);
    if (!raw) return null;
    const r = JSON.parse(raw) as Partial<DeviceRecord>;
    if (typeof r.owner !== 'string' || typeof r.subscriptionId !== 'string') return null;
    return {
      owner: r.owner,
      subscriptionId: r.subscriptionId,
      kinds: Array.isArray(r.kinds) ? r.kinds : [],
      language: r.language === 'hi' ? 'hi' : 'en',
    };
  } catch {
    return null;
  }
}

/**
 * Counts writes to the record, so the menu and the settings page see the same state. Another
 * tab's write arrives as a `storage` event.
 */
const recordWrites = createStore(0);

export function writeRecord(r: DeviceRecord | null) {
  try {
    if (r) localStorage.setItem(RECORD_KEY, JSON.stringify(r));
    else localStorage.removeItem(RECORD_KEY);
  } catch {
    // Storage blocked: push still works until the next visit.
  }
  recordWrites.set(recordWrites.get() + 1);
}

export function subscribeRecord(listener: () => void): () => void {
  const onStorage = (e: StorageEvent) => {
    if (e.key === RECORD_KEY || e.key === null) listener();
  };
  window.addEventListener('storage', onStorage);
  const stop = recordWrites.subscribe(listener);
  return () => {
    window.removeEventListener('storage', onStorage);
    stop();
  };
}

/* ---------- the browser's permission ---------- */

/** The notification permission, or `unsupported` where the browser has none. */
export function notificationPermission(
  win: Window = window,
): NotificationPermission | 'unsupported' {
  return 'Notification' in win ? Notification.permission : 'unsupported';
}

const permissionChanges = createStore(0);

/**
 * Calls `listener` when the permission may have changed: after this app asked for it, when
 * the user changes it in the browser's site settings (where the browser reports that), and
 * when the user comes back to the tab.
 */
export function subscribePermission(listener: () => void): () => void {
  const stop = permissionChanges.subscribe(listener);
  const onVisible = () => {
    if (document.visibilityState === 'visible') listener();
  };
  document.addEventListener('visibilitychange', onVisible);
  let status: PermissionStatus | undefined;
  let gone = false;
  void navigator.permissions
    ?.query({ name: 'notifications' })
    .then((s) => {
      if (gone) return;
      status = s;
      s.addEventListener('change', listener);
    })
    .catch(() => undefined);
  return () => {
    gone = true;
    stop();
    document.removeEventListener('visibilitychange', onVisible);
    status?.removeEventListener('change', listener);
  };
}

/* ---------- the browser's subscription ---------- */

async function registration(): Promise<ServiceWorkerRegistration | undefined> {
  if (!('serviceWorker' in navigator)) return undefined;
  return navigator.serviceWorker.getRegistration('/');
}

export async function browserSubscription(): Promise<PushSubscription | null> {
  return (await workerSubscription()) ?? null;
}

/** Like browserSubscription, but `undefined` when no service worker is registered yet. */
export async function workerSubscription(): Promise<PushSubscription | null | undefined> {
  const reg = await registration();
  return reg ? reg.pushManager.getSubscription() : undefined;
}

export class PushSetupError extends Error {
  constructor(readonly reason: 'denied' | 'noWorker' | 'failed') {
    super(reason);
    this.name = 'PushSetupError';
  }
}

/**
 * Asks for permission (only ever from a click) and subscribes with the server's key. An old
 * subscription made with another key is replaced.
 */
export async function subscribeBrowser(publicKey: string): Promise<PushSubscription> {
  const permission = await Notification.requestPermission();
  permissionChanges.set(permissionChanges.get() + 1);
  if (permission !== 'granted') throw new PushSetupError('denied');
  const reg = await registration();
  if (!reg) throw new PushSetupError('noWorker');
  const key = keyBytes(publicKey);
  const old = await reg.pushManager.getSubscription();
  if (old) {
    const oldKey = old.options.applicationServerKey;
    const same = oldKey && sameBytes(new Uint8Array(oldKey), key);
    if (same) return old;
    await old.unsubscribe();
  }
  try {
    return await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
  } catch {
    throw new PushSetupError('failed');
  }
}

function sameBytes(a: Uint8Array, b: Uint8Array) {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

/** Drops the browser's subscription, so the push service stops delivering to this device. */
export async function unsubscribeBrowser(): Promise<void> {
  const sub = await browserSubscription().catch(() => null);
  await sub?.unsubscribe().catch(() => false);
}
