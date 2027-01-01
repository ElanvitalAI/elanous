import type { RoomsFetcher } from './rooms-client';

// Rooms shares the browser subscription with other notification features. Never
// unsubscribe it locally when disabling rooms, or those features stop working.
export async function enableRoomPush(client: RoomsFetcher, sw: Pick<ServiceWorkerContainer, 'ready'>, permission: () => Promise<NotificationPermission>): Promise<string> {
  if (await permission() !== 'granted') throw new Error('Notification permission was not granted');
  const { publicKey } = await client.fetchJson<{ publicKey: string }>('/v1/rooms/push/key');
  const padded = (publicKey + '='.repeat((4 - publicKey.length % 4) % 4)).replace(/-/g, '+').replace(/_/g, '/');
  const key = Uint8Array.from(atob(padded), (c) => c.charCodeAt(0));
  const registration = await sw.ready;
  const existing = await registration.pushManager.getSubscription();
  const sub = existing ?? await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key as unknown as BufferSource });
  const result = await client.fetchJson<{ id: string }>('/v1/rooms/push', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ subscription: { ...sub.toJSON(), lang: globalThis.navigator?.language } }),
  });
  if (!result.id) throw new Error('Missing subscription id');
  return result.id;
}

export async function disableRoomPush(client: RoomsFetcher, id: string): Promise<void> {
  await client.fetchJson(`/v1/rooms/push/${encodeURIComponent(id)}`, { method: 'DELETE' });
}
