// OFFICE-PC-DOOR — the relay with one door: enrolled office PCs pull work and return receipts, nothing else.
// `eln grant serve` also carries class codes, model calls and the HQ brain on the same port. This one starts from an empty
// relay (no provider keys, no model relay, no brain) and lets seven worker paths through, so a missed path is a 404, not a leak.
// 🔗 내부 문서 `WINDOWS-OFFICE-UNION` §5
import { readFileSync } from 'node:fs';
import { isIPv4, isIPv6 } from 'node:net';
import { join } from 'node:path';
import { parse } from 'yaml';
import { policiesDir, withOpsValues } from '../ops-values/reader.js';
import type { GrantPolicy } from './policy.js';
import { serveGrantRelay } from './relay-peer.js';
import { makeGrantRelay, type GrantAuditRow } from './relay.js';
import { spotSeat } from './spot.js';
import type { GrantStore } from './store.js';
import { workerPolicy } from './worker-local.js';

/** Loopback only: `tailscale serve` puts HTTPS in front of it, and nothing on the office network can reach the port itself. */
export const OFFICE_DOOR_BIND = '127.0.0.1';
const METHODS: Readonly<Record<string, string>> = {
  nonce: 'POST', hello: 'POST', heartbeat: 'POST', checkpoint: 'POST', result: 'POST', lease: 'GET', events: 'GET',
};

export interface OfficeDoorPolicy { readonly enabled: boolean; readonly port: number; readonly pcs: readonly string[] }

/** Shipped closed. The live values come from the ops ledger; an unreadable ledger or a wrong value reads as closed. */
export function officeDoorPolicy(raw: unknown = withOpsValues('compute-grant.yaml', parse(readFileSync(join(policiesDir(), 'compute-grant.yaml'), 'utf8')))): OfficeDoorPolicy {
  const door = (raw as { office_door?: Record<string, unknown> } | null)?.office_door ?? {};
  const port = Number(door.port);
  const pcs = typeof door.pcs === 'string' ? door.pcs.split(',').map((pc) => pc.trim()).filter(Boolean) : [];
  const valid = Number.isInteger(port) && port >= 1024 && port <= 65535 && pcs.length > 0;
  return { enabled: door.enabled === true && valid, port, pcs };
}

/** Tailscale's own ranges: 100.64.0.0/10 and fd7a:115c:a1e0::/48. A home, office or public address is not one. */
export function isTailnetAddress(ip: string): boolean {
  if (isIPv4(ip)) { const [a, b] = ip.split('.').map(Number); return a === 100 && b! >= 64 && b! <= 127; }
  return isIPv6(ip) && ip.toLowerCase().startsWith('fd7a:115c:a1e0:');
}

export function makeOfficeDoor(deps: { store: GrantStore; grant(): GrantPolicy; door(): OfficeDoorPolicy; record(row: GrantAuditRow): void; now?: () => number }) {
  const relay = makeGrantRelay({
    store: deps.store, policy: deps.grant, adapters: {}, keyFor: async () => null,
    peer: (request) => request.headers.get('x-eln-peer') || null, record: deps.record, ...(deps.now ? { now: deps.now } : {}),
  });
  const refuse = (status: number, code: string, peer: string | null) => {
    try { deps.record({ event: 'spot', job: 'office-door', outcome: 'refused', code, peer }); } catch { /* audit never opens the door */ }
    return Response.json({ error: { code } }, { status, headers: { 'cache-control': 'no-store' } });
  };
  /** `request` already went through withPeer: x-eln-peer is the caller, never what the caller claims. */
  async function handle(request: Request, onLongRun?: () => void): Promise<Response> {
    const peer = request.headers.get('x-eln-peer');
    const door = deps.door();
    if (!door.enabled) return refuse(503, 'door-closed', peer);
    // Funnel would put the same port on the internet; its requests carry this header and a public address.
    if (!peer || !isTailnetAddress(peer) || request.headers.has('tailscale-funnel-request')) return refuse(403, 'not-tailnet', peer);
    const action = /^\/v1\/spot\/([a-z]+)$/.exec(new URL(request.url).pathname)?.[1] ?? '';
    if (!Object.hasOwn(METHODS, action)) return refuse(404, 'not-found', peer);
    if (request.method !== METHODS[action]) return refuse(405, 'method', peer);
    const { spot, relay: limits } = deps.grant();
    const owned = workerPolicy().identity_kinds.owned;
    if (!spot) return refuse(404, 'not-found', peer);
    let pc: string | null = null; // the PC this request speaks for (a nonce speaks for nobody yet)
    if (action === 'hello') {
      const length = Number(request.headers.get('content-length') ?? NaN);
      if (!(length <= limits.maxBodyBytes)) return refuse(413, 'body-size', peer);
      const body = await request.clone().json().catch(() => null) as { kind?: unknown; host?: unknown } | null;
      if (body?.kind !== owned || typeof body.host !== 'string' || !door.pcs.includes(body.host)) return refuse(401, 'not-listed', peer);
      pc = body.host;
    } else if (action !== 'nonce') {
      const seat = spotSeat(deps.store.db, request, spot, deps.now?.() ?? Date.now());
      if (seat?.kind !== owned || !door.pcs.includes(seat.instanceId)) return refuse(401, 'not-listed', peer);
      pc = seat.instanceId;
    }
    const response = await relay.handle(request, onLongRun);
    // A lease waits up to a minute for work. If the door closed or this PC left the list meanwhile, the answer does not go out;
    // the job's lease runs out and another PC gets it.
    const after = deps.door();
    if (!after.enabled) return refuse(503, 'door-closed', peer);
    return pc !== null && !after.pcs.includes(pc) ? refuse(401, 'not-listed', peer) : response;
  }
  return { handle };
}

export function serveOfficeDoor(deps: Parameters<typeof makeOfficeDoor>[0], port = deps.door().port) {
  if (!deps.door().enabled) throw new Error('The office PC door is closed. office_door.enabled and office_door.pcs are operating values (eln ops-value).');
  return serveGrantRelay({ relay: makeOfficeDoor(deps), hostname: OFFICE_DOOR_BIND, port, trustedProxies: [OFFICE_DOOR_BIND] });
}
