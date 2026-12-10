// kit/compute-grant — who is calling, when the relay sits behind a TLS proxy (GRANT-RELAY-PROXY-PEER · 대표 12-10 15:3x
// «강의 릴레이 = 클라우드 공개 HTTPS»). 🔗 내부 문서 `COMPUTE-GRANT` §3c
//
// A public relay runs as `eln grant serve --bind 127.0.0.1` behind a TLS proxy (Caddy · automatic certificates). Then every
// socket is the proxy's, so the per-caller guards (redeem tries per minute · audit `peer`) would see one caller for everyone.
//   · only a socket address listed in `relay.trusted_proxies` may speak for the caller, through X-Forwarded-For
//   · the caller = the right-most X-Forwarded-For hop that is not itself a trusted proxy (left hops are client-written)
//   · any other socket: the header is ignored — a student cannot pick another student's address (or a fresh one per try)
// The host-local overlay (`ELANOUS_GRANT_RELAY_LOCAL` → a YAML whose `relay:` keys win over the packaged policy) carries what
// differs per relay host — public_base · trusted_proxies · the per-caller limit for a classroom behind one NAT — so no host
// address or domain is written into the repository policy.
import { existsSync, readFileSync } from 'node:fs';
import { isIP } from 'node:net';
import { parse as parseYaml } from 'yaml';

/** `::ffff:127.0.0.1` → `127.0.0.1` · trims · '' when it is not an IP address */
export function normalizeIp(raw: string | null | undefined): string {
  let s = String(raw ?? '').trim();
  if (s.startsWith('[') && s.includes(']')) s = s.slice(1, s.indexOf(']'));
  if (/^::ffff:\d+\.\d+\.\d+\.\d+$/i.test(s)) s = s.slice(7);
  return isIP(s) ? s.toLowerCase() : '';
}

/** The caller's address for the relay's per-caller guards and audit rows. */
export function peerOf(socketIp: string | null | undefined, forwardedFor: string | null | undefined, trustedProxies: readonly string[]): string {
  const socket = normalizeIp(socketIp);
  const trusted = new Set(trustedProxies.map(normalizeIp).filter(Boolean));
  if (!socket || !trusted.has(socket) || !forwardedFor) return socket;
  const hops = forwardedFor.split(',').map((h) => normalizeIp(h));
  for (let i = hops.length - 1; i >= 0; i--) {
    const hop = hops[i]!;
    if (!hop) return socket; // a malformed hop: do not trust anything to its left
    if (!trusted.has(hop)) return hop;
  }
  return socket;
}

const RELAY_OVERLAY_KEYS = ['bind', 'port', 'public_base', 'max_body_bytes', 'redeem_per_peer_per_min', 'trusted_proxies'] as const;

const plainObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** The packaged policy with this host's `relay:` overlay laid over it. Only `relay:` at the top and only relay keys under it —
 *  anything else (a `jobs:` block, keys without the `relay:` wrapper, a list) is a named error, never a silent fallback. */
export function withRelayOverlay(raw: unknown, overlay: unknown): unknown {
  const base = plainObject(raw) ? raw : {};
  if (overlay === null || overlay === undefined) return base;
  if (!plainObject(overlay)) throw new Error('compute-grant relay overlay: expected a map with one `relay:` block');
  const top = Object.keys(overlay).filter((k) => k !== 'relay');
  if (top.length) throw new Error(`compute-grant relay overlay: unknown top-level key(s) ${top.join(', ')} — only \`relay:\` is allowed`);
  const o = overlay.relay;
  if (o === null || o === undefined) return base;
  if (!plainObject(o)) throw new Error('compute-grant relay overlay: `relay:` must be a map');
  const bad = Object.keys(o).filter((k) => !(RELAY_OVERLAY_KEYS as readonly string[]).includes(k));
  if (bad.length) throw new Error(`compute-grant relay overlay: unknown key(s) ${bad.join(', ')} — allowed: ${RELAY_OVERLAY_KEYS.join(', ')}`);
  return { ...base, relay: { ...(plainObject(base.relay) ? base.relay : {}), ...o } };
}

/** `relay.trusted_proxies` → normalized addresses · a list item that is not an IP address (a typo, `localhost`, a CIDR) is a
 *  named error: a silently dropped proxy would quietly make every caller the proxy again. */
export function parseTrustedProxies(v: unknown): string[] {
  if (v === null || v === undefined) return [];
  if (!Array.isArray(v)) throw new Error('compute-grant policy: relay.trusted_proxies must be a list of IP addresses');
  return v.map((a) => {
    const ip = normalizeIp(typeof a === 'string' ? a : '');
    if (!ip) throw new Error(`compute-grant policy: relay.trusted_proxies has ${JSON.stringify(a)} — not an IP address (no names, no CIDR)`);
    return ip;
  });
}

/** Read the overlay named by `ELANOUS_GRANT_RELAY_LOCAL` (unset = none · set but missing = an error, not a silent default). */
export function readRelayOverlay(path = typeof process === 'undefined' ? undefined : process.env.ELANOUS_GRANT_RELAY_LOCAL): unknown {
  if (!path) return null;
  if (!existsSync(path)) throw new Error(`compute-grant relay overlay not found: ${path} (ELANOUS_GRANT_RELAY_LOCAL)`);
  return parseYaml(readFileSync(path, 'utf8'));
}

/** The request the relay handles: the caller's address in `x-eln-peer`, always overwritten (a client-sent value never counts). */
export function withPeer(req: Request, socketIp: string | null | undefined, trustedProxies: readonly string[]): Request {
  const h = new Headers(req.headers);
  h.set('x-eln-peer', peerOf(socketIp, req.headers.get('x-forwarded-for'), trustedProxies));
  return new Request(req, { headers: h });
}
