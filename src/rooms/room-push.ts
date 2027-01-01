// Room subscriptions are separate from the legacy owner-wide push list: that list broadcasts.
import type { Later } from '../members/later.js';
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { canSeeRoom, isAgentAddress, isRoomId, type RoomLedger, type RoomPrincipal } from './room-ledger.js';
import { sendPushToRecord, type PushPayload } from '../web-push/sender.js';
import { ROOM_MESSAGE_TOPIC } from '../loops/trigger-events.js';
import { localNexusBaseUrl, readLocalNexusToken } from '../nexus/local-endpoint.js';
import {
  emptyGraphCapabilityRegistry, registerGraphCapabilityContract, registerGraphCapabilityProviderDeclaration,
} from '../graph-runner/capabilities.js';
import { createNotifyCapabilityProvider, NOTIFY_CHANNEL_CONTRACT } from '../graph-runner/capability-providers/notify.js';
import { addSubscription, noticeLang, removeSubscription, type PushSubscriptionRecord } from '../web-push/subscriptions.js';
import { noticePush } from '../notices/notice-policy.js';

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
  principalForOwner: (owner: string) => Later<RoomPrincipal | null>;
  /** The one whose notices go through the door (ONE-DOOR-FOR-NOTICES): their phone is asked once for everything, not once more for rooms. */
  mine?: string;
  send?: (record: PushSubscriptionRecord, payload: PushPayload) => Promise<{ ok: boolean; remove: boolean }>;
}) {
  const path = join(opts.dir, 'push-subscriptions.json');
  const read = (): RecordWithOwner[] => {
    try { const data: unknown = JSON.parse(readFileSync(path, 'utf8')); return Array.isArray(data) ? data : []; }
    catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') return []; throw e; }
  };
  const write = (records: RecordWithOwner[]) => { mkdirSync(opts.dir, { recursive: true }); writeFileSync(path, JSON.stringify(records), { mode: 0o600 }); };
  if (opts.mine) {
    const all = read(), mine = all.filter((r) => r.owner === opts.mine);
    for (const { subscription, lang } of mine) addSubscription({ subscription, ...(lang ? { lang } : {}) });
    if (mine.length) write(all.filter((r) => r.owner !== opts.mine));
  }
  const listener = opts.ledger.onMessage((message, room) => {
    // Refresh membership and account status at delivery time, not at subscription time.
    void (async () => {
      for (const record of read()) {
        try {
          if (!isSafeRoomPushEndpoint(record.subscription?.endpoint)) continue;
          const principal = await opts.principalForOwner(record.owner);
          if (!principal || principal.kind !== 'human' || principal.address === message.from || !room.members.has(principal.address) || !canSeeRoom(principal, room)) continue;
          const result = await (opts.send ?? sendPushToRecord)(record, noticePush('room_message', {
            url: `/app/rooms/?room=${encodeURIComponent(room.id)}`, tag: `room-${room.id}`,
          }));
          if (result.remove) write(read().filter((r) => r.id !== record.id));
        } catch { /* one failed recipient must not break posting or other recipients */ }
      }
    })().catch(() => {});
  });
  return {
    subscribe(owner: string, value: unknown): string | null {
      const { lang, ...sub } = (value ?? {}) as Partial<PushSubscriptionRecord['subscription']> & { lang?: unknown };
      if (!isSafeRoomPushEndpoint(sub.endpoint) || typeof sub.keys?.p256dh !== 'string' || typeof sub.keys?.auth !== 'string' || !sub.keys.p256dh || !sub.keys.auth || sub.keys.p256dh.length > 512 || sub.keys.auth.length > 512) return null;
      if (owner === opts.mine) return addSubscription({ subscription: sub as PushSubscriptionRecord['subscription'], ...(noticeLang(lang) ? { lang: noticeLang(lang) } : {}) }).id;
      const records = read();
      const existing = records.find((r) => r.subscription.endpoint === sub.endpoint);
      if (existing && existing.owner !== owner) return null;
      const id = existing?.id ?? randomUUID();
      write([...records.filter((r) => r.id !== id), { id, owner, subscription: sub as PushSubscriptionRecord['subscription'], lang: noticeLang(lang), createdAt: existing?.createdAt ?? Date.now() }]);
      return id;
    },
    unsubscribe(owner: string, id: string): void { if (owner === opts.mine) { removeSubscription(id); return; } write(read().filter((r) => r.id !== id || r.owner !== owner)); },
    dispose: () => listener.dispose(),
  };
}

export const ROOM_NOTIFY_CONTRACT = 'notify.room@1' as const;

/** Deliver through the same authenticated POST as an invited Rooms agent. */
export function createRoomNotifyRegistry(transport: {
  fetch: (url: string, init: RequestInit) => Promise<Response>;
  baseUrl: () => string | undefined;
  token: () => string | undefined;
} = { fetch, baseUrl: localNexusBaseUrl, token: readLocalNexusToken }) {
  const reasonOf = (context: { graphInput?: unknown; input: unknown }) =>
    ((context.graphInput ?? context.input) as { reason?: unknown } | null)?.reason;
  const invoke = createNotifyCapabilityProvider(async (message, context) => {
    const reason = reasonOf(context);
    const prefix = `condition: ${ROOM_MESSAGE_TOPIC} `;
    if (typeof reason !== 'string' || !reason.startsWith(prefix)) return false;
    const target = JSON.parse(reason.slice(prefix.length)) as { roomId?: unknown; messageId?: unknown; agent?: unknown };
    const configuredAgent = (context.nodeInput as { agent?: unknown } | undefined)?.agent;
    const agent = configuredAgent ?? target.agent;
    if (!isRoomId(target.roomId) || typeof target.messageId !== 'string' || !target.messageId || !isAgentAddress(agent)) return false;
    const base = transport.baseUrl();
    const token = transport.token();
    if (!base || !token) return false;
    const response = await transport.fetch(`${base}/v1/rooms/${encodeURIComponent(target.roomId)}/messages`, {
      method: 'POST',
      redirect: 'error',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      signal: context.signal,
      body: JSON.stringify({
        body: message.text, replyTo: target.messageId, as: agent,
        ...(message.actions?.length ? { card: {
          options: message.actions.map(({ id, label }) => ({ key: id, label })),
          ...(message.refId ? { decisionRef: message.refId } : {}),
        } } : {}),
      }),
    });
    await response.body?.cancel();
    return response.ok;
  }, (context) => ({ reason: reasonOf(context), agent: (context.nodeInput as { agent?: unknown } | undefined)?.agent }));
  const registry = registerGraphCapabilityContract(emptyGraphCapabilityRegistry(), {
    ...NOTIFY_CHANNEL_CONTRACT, id: ROOM_NOTIFY_CONTRACT,
    input: {
      ...NOTIFY_CHANNEL_CONTRACT.input,
      properties: { ...(NOTIFY_CHANNEL_CONTRACT.input.properties as Record<string, unknown>), agent: { type: 'string' } },
    },
  });
  return registerGraphCapabilityProviderDeclaration(registry, {
    id: 'room', provides: [ROOM_NOTIFY_CONTRACT], tier: 'free', invoke,
  });
}
