// Room subscriptions are separate from the legacy owner-wide push list: that list broadcasts.
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { canSeeRoom, type RoomLedger, type RoomPrincipal } from './room-ledger.js';
import { sendPushToRecord, type PushPayload } from '../web-push/sender.js';
import type { PushSubscriptionRecord } from '../web-push/subscriptions.js';

// Restrict outbound requests to browser push services, never arbitrary HTTPS hosts.
// Exact Chrome/Firefox hosts; Apple uses per-region subdomains under its push domain.
export function isSafeRoomPushEndpoint(endpoint: unknown): boolean {
  if (typeof endpoint !== 'string' || endpoint.length > 4096) return false;
  try {
    const u = new URL(endpoint);
    const host = u.hostname.toLowerCase();
    return u.protocol === 'https:' && !u.username && !u.password && !u.port && !u.hash &&
      (host === 'fcm.googleapis.com' || host === 'updates.push.services.mozilla.com' ||
       host === 'web.push.apple.com' || /^[a-z0-9-]+\.push\.apple\.com$/.test(host));
  } catch { return false; }
}

type RecordWithOwner = PushSubscriptionRecord & { owner: string };

export function createRoomPush(opts: {
  dir: string; ledger: RoomLedger;
  principalForOwner: (owner: string) => RoomPrincipal | null;
  send?: (record: PushSubscriptionRecord, payload: PushPayload) => Promise<{ ok: boolean; remove: boolean }>;
}) {
  const path = join(opts.dir, 'push-subscriptions.json');
  const read = (): RecordWithOwner[] => {
    try { const data: unknown = JSON.parse(readFileSync(path, 'utf8')); return Array.isArray(data) ? data : []; }
    catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') return []; throw e; }
  };
  const write = (records: RecordWithOwner[]) => { mkdirSync(opts.dir, { recursive: true }); writeFileSync(path, JSON.stringify(records), { mode: 0o600 }); };
  const listener = opts.ledger.onMessage((message, room) => {
    // Refresh membership and account status at delivery time, not at subscription time.
    void (async () => {
      for (const record of read()) {
        try {
          if (!isSafeRoomPushEndpoint(record.subscription?.endpoint)) continue;
          const principal = opts.principalForOwner(record.owner);
          if (!principal || principal.kind !== 'human' || principal.address === message.from || !room.members.has(principal.address) || !canSeeRoom(principal, room)) continue;
          const result = await (opts.send ?? sendPushToRecord)(record, {
            title: 'New room message', body: 'Open Rooms to view it.', url: '/app/rooms', tag: `room-${room.id}`,
          });
          if (result.remove) write(read().filter((r) => r.id !== record.id));
        } catch { /* one failed recipient must not break posting or other recipients */ }
      }
    })().catch(() => {});
  });
  return {
    subscribe(owner: string, value: unknown): string | null {
      const sub = value as PushSubscriptionRecord['subscription'] | null;
      if (!sub || !isSafeRoomPushEndpoint(sub.endpoint) || typeof sub.keys?.p256dh !== 'string' || typeof sub.keys?.auth !== 'string' || !sub.keys.p256dh || !sub.keys.auth || sub.keys.p256dh.length > 512 || sub.keys.auth.length > 512) return null;
      const records = read();
      const existing = records.find((r) => r.subscription.endpoint === sub.endpoint);
      if (existing && existing.owner !== owner) return null;
      const id = existing?.id ?? randomUUID();
      write([...records.filter((r) => r.id !== id), { id, owner, subscription: sub, createdAt: existing?.createdAt ?? Date.now() }]);
      return id;
    },
    unsubscribe(owner: string, id: string): void { write(read().filter((r) => r.id !== id || r.owner !== owner)); },
    dispose: () => listener.dispose(),
  };
}
