import { describe, expect, test } from 'bun:test';
import { enableRoomPush, disableRoomPush } from './rooms-push';

const wire = { endpoint: 'https://fcm.googleapis.com/device', keys: { p256dh: 'a', auth: 'b' } };
function fixture(existing = false) {
  const calls: { path: string; init?: RequestInit }[] = [];
  let subscribed = 0;
  const client = { async fetchJson(path: string, init?: RequestInit): Promise<any> {
    calls.push({ path, init });
    if (path.endsWith('/key')) return { publicKey: 'AQID' };
    if (init?.method === 'POST') return { id: 'abc/def' };
    return { ok: true };
  } };
  const sub = { toJSON: () => wire };
  const sw = { ready: Promise.resolve({ pushManager: {
    getSubscription: async () => existing ? sub : null,
    subscribe: async (options: any) => { subscribed++; expect(Array.from(options.applicationServerKey)).toEqual([1, 2, 3]); return sub; },
  } }) } as unknown as Pick<ServiceWorkerContainer, 'ready'>;
  return { client, sw, calls, getSubscribed: () => subscribed };
}
describe('room push client', () => {
  test('permission, VAPID, browser registration, authenticated API registration and owned deletion', async () => {
    const f = fixture();
    const id = await enableRoomPush(f.client, f.sw, async () => 'granted');
    expect(id).toBe('abc/def'); expect(f.getSubscribed()).toBe(1);
    expect(f.calls.map(c => c.path)).toEqual(['/v1/rooms/push/key', '/v1/rooms/push']);
    expect(JSON.parse(f.calls[1]!.init!.body as string)).toEqual({ subscription: wire });
    await disableRoomPush(f.client, id);
    expect(f.calls[2]!.path).toBe('/v1/rooms/push/abc%2Fdef');
    expect(f.calls[2]!.init!.method).toBe('DELETE');
  });
  test('reuses existing browser subscription, and denied permission makes no request', async () => {
    const f = fixture(true); await enableRoomPush(f.client, f.sw, async () => 'granted');
    expect(f.getSubscribed()).toBe(0);
    const denied = fixture();
    await expect(enableRoomPush(denied.client, denied.sw, async () => 'denied')).rejects.toThrow();
    expect(denied.calls).toEqual([]);
  });
});
