// GRANT-RELAY-PROXY-PEER sim — a public relay behind a TLS proxy (대표 12-10 15:3x «강의 릴레이 = 클라우드 공개 HTTPS»).
// Real sockets on loopback: the relay as `eln grant serve` wires it (withPeer), a forwarding proxy in front (what Caddy does),
// and callers that try to spoof. No shadow mode: these scenes, then the cloud relay live.
import { describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { previewCode } from './client.js';
import { COMPUTE_GRANT_POLICY_PATH, loadGrantPolicy, parseGrantPolicy, type GrantPolicy } from './policy.js';

import { makeGrantRelay, type GrantAuditRow } from './relay.js';
import { normalizeIp, peerOf, readRelayOverlay, withPeer, withRelayOverlay } from './relay-peer.js';
import { GrantStore } from './store.js';

function relayWorld(policy: GrantPolicy) {
  const store = new GrantStore(':memory:');
  const audit: GrantAuditRow[] = [];
  const relay = makeGrantRelay({ store, policy: () => policy, adapters: {}, keyFor: async () => null, peer: (r) => r.headers.get('x-eln-peer') || null, record: (r) => audit.push(r) });
  // the same fetch `eln grant serve` installs
  const server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: (req, srv) => relay.handle(withPeer(req, srv.requestIP(req)?.address, policy.relay.trustedProxies)) });
  const grant = store.createGrant({ label: 'Class credit', provider: 'runpod', secretRef: 'x', budgetMicros: 1_000_000, perSeatMicros: 100_000, expiresAt: '2099-01-01T00:00:00.000Z', allow: [], runsPerHour: 1, concurrent: 1 }); // 출처: 내부 문서 `COMPUTE-GRANT` §3c sim fixture
  const code = store.share(grant.id, 40, null).code;
  return { store, audit, server, code, base: `http://127.0.0.1:${server.port}` };
}

/** A TLS-proxy stand-in on loopback: forwards to the relay and appends the client address it was told to X-Forwarded-For. */
function proxyTo(relayBase: string) {
  return Bun.serve({
    hostname: '127.0.0.1', port: 0,
    fetch: async (req) => {
      const u = new URL(req.url);
      const h = new Headers(req.headers);
      const client = h.get('x-test-client') ?? '';
      h.delete('x-test-client');
      const prior = h.get('x-forwarded-for');
      h.set('x-forwarded-for', prior ? `${prior}, ${client}` : client);
      return fetch(`${relayBase}${u.pathname}${u.search}`, { method: req.method, headers: h, body: req.method === 'GET' ? undefined : await req.arrayBuffer() });
    },
  });
}

const as = (client: string, extra: Record<string, string> = {}) => (url: string, init?: RequestInit) => {
  const h = new Headers(init?.headers); h.set('x-test-client', client);
  for (const [k, v] of Object.entries(extra)) h.set(k, v);
  return fetch(url, { ...init, headers: h });
};

describe('GRANT-RELAY-PROXY-PEER — the caller behind a TLS proxy', () => {
  test('peerOf: only a trusted socket may name the caller · right-most untrusted hop · malformed hop stops the walk', () => {
    const t = ['127.0.0.1', '::1'];
    expect(peerOf('127.0.0.1', '203.0.113.7', t)).toBe('203.0.113.7');
    expect(peerOf('::ffff:127.0.0.1', '198.51.100.1, 203.0.113.7', t)).toBe('203.0.113.7'); // left hops are client-written
    expect(peerOf('127.0.0.1', '203.0.113.7, 127.0.0.1', t)).toBe('203.0.113.7'); // a trusted hop is skipped
    expect(peerOf('127.0.0.1', '203.0.113.7, not-an-ip', t)).toBe('127.0.0.1');
    expect(peerOf('127.0.0.1', null, t)).toBe('127.0.0.1');
    expect(peerOf('198.51.100.9', '203.0.113.7', t)).toBe('198.51.100.9'); // untrusted socket: header ignored
    expect(peerOf('127.0.0.1', '203.0.113.7', [])).toBe('127.0.0.1'); // packaged default: no proxy trusted
    expect(normalizeIp('[2001:db8::1]')).toBe('2001:db8::1');
    expect(normalizeIp('garbage')).toBe('');
  });

  test('scene: two classroom callers through the proxy keep separate redeem-try counters; a third NAT-shared address is limited alone', async () => {
    const policy = parseGrantPolicy({ relay: { redeem_per_peer_per_min: 2, trusted_proxies: ['127.0.0.1'] } });
    const w = relayWorld(policy);
    const proxy = proxyTo(w.base);
    const via = `http://127.0.0.1:${proxy.port}`;
    const wrong = w.code === 'ELN-2222-2222' ? 'ELN-3333-3333' : 'ELN-2222-2222';
    try {
      for (let i = 0; i < 2; i++) {
        expect((await previewCode(wrong, { relay: via, fetch: as('203.0.113.10') })).code).toBe('unknown-code');
        expect((await previewCode(w.code, { relay: via, fetch: as('203.0.113.20') })).ok).toBe(true);
      }
      const third = await previewCode(wrong, { relay: via, fetch: as('203.0.113.10') });
      expect(third.ok).toBe(false);
      expect((third as { code: string }).code).toBe('rate-limited');
      expect((await previewCode(w.code, { relay: via, fetch: as('203.0.113.20') })).ok).toBe(true);
      const peers = new Set(w.audit.map((r) => r.peer));
      expect(peers.has('203.0.113.10')).toBe(true);
      expect(peers.has('203.0.113.20')).toBe(true);
      expect(peers.has('127.0.0.1')).toBe(false); // without the fix every caller would be the proxy
    } finally { proxy.stop(true); w.server.stop(true); }
  });

  test('edge: a caller who speaks to the relay directly cannot pick its address with X-Forwarded-For or x-eln-peer', async () => {
    const policy = parseGrantPolicy({ relay: { redeem_per_peer_per_min: 1, trusted_proxies: ['192.0.2.1'] } }); // the proxy is elsewhere
    const w = relayWorld(policy);
    try {
      const spoof = (n: number) => (url: string, init?: RequestInit) => {
        const h = new Headers(init?.headers); h.set('x-forwarded-for', `203.0.113.${n}`); h.set('x-eln-peer', `198.51.100.${n}`);
        return fetch(url, { ...init, headers: h });
      };
      const wrong = w.code === 'ELN-2222-2222' ? 'ELN-3333-3333' : 'ELN-2222-2222';
      expect((await previewCode(wrong, { relay: w.base, fetch: spoof(1) })).code).toBe('unknown-code');
      const second = await previewCode(wrong, { relay: w.base, fetch: spoof(2) }); // a fresh fake address each try does not help
      expect((second as { code: string }).code).toBe('rate-limited');
      expect(w.audit.every((r) => r.peer === '127.0.0.1')).toBe(true);
    } finally { w.server.stop(true); }
  });

  test('host overlay: relay keys only · lays over the packaged policy · unknown keys and a missing file are named errors', () => {
    const packaged = parseYaml(readFileSync(COMPUTE_GRANT_POLICY_PATH, 'utf8'));
    expect(parseGrantPolicy(packaged).relay.trustedProxies).toEqual([]);
    const dir = mkdtempSync(join(tmpdir(), 'grant-overlay-'));
    const file = join(dir, 'relay.local.yaml');
    writeFileSync(file, 'relay:\n  public_base: https://relay.example.test\n  trusted_proxies: ["127.0.0.1", "::1"]\n  redeem_per_peer_per_min: 120\n');
    const p = parseGrantPolicy(withRelayOverlay(packaged, readRelayOverlay(file)));
    expect(p.relay.publicBase).toBe('https://relay.example.test');
    expect(p.relay.trustedProxies).toEqual(['127.0.0.1', '::1']);
    expect(p.relay.redeemPerPeerPerMin).toBe(120);
    expect(p.relay.port).toBe(parseGrantPolicy(packaged).relay.port); // untouched keys stay
    expect(Object.keys(p.jobs)).toEqual(Object.keys(parseGrantPolicy(packaged).jobs));
    expect(() => withRelayOverlay(packaged, { relay: { jobs: {} } })).toThrow(/unknown key/);
    expect(() => readRelayOverlay(join(dir, 'nope.yaml'))).toThrow(/not found/);
    expect(readRelayOverlay('')).toBeNull();
    // only `relay:` at the top, a map under it — never a silent fallback to the packaged values
    expect(() => withRelayOverlay(packaged, { public_base: 'https://relay.example.test' })).toThrow(/top-level/);
    expect(() => withRelayOverlay(packaged, { relay: {}, jobs: {} })).toThrow(/top-level/);
    expect(() => withRelayOverlay(packaged, { relay: ['x'] })).toThrow(/must be a map/);
    expect(() => withRelayOverlay(packaged, ['relay'])).toThrow(/expected a map/);
    // a proxy entry that is not an IP address is refused, not dropped
    for (const bad of ['localhost', '10.0.0.0/8', '127.0.0.l', 7]) {
      expect(() => parseGrantPolicy({ relay: { trusted_proxies: [bad] } })).toThrow(/not an IP address/);
    }
    expect(() => parseGrantPolicy({ relay: { trusted_proxies: '127.0.0.1' } })).toThrow(/must be a list/);
  });

  test('loadGrantPolicy reads ELANOUS_GRANT_RELAY_LOCAL: set → laid over · unset → packaged · set to a missing file → named error', () => {
    const dir = mkdtempSync(join(tmpdir(), 'grant-overlay-env-'));
    const file = join(dir, 'relay.local.yaml');
    writeFileSync(file, 'relay:\n  public_base: https://relay.example.test\n  trusted_proxies: ["127.0.0.1"]\n');
    const prev = process.env.ELANOUS_GRANT_RELAY_LOCAL;
    try {
      delete process.env.ELANOUS_GRANT_RELAY_LOCAL;
      expect(loadGrantPolicy().relay.trustedProxies).toEqual([]);
      process.env.ELANOUS_GRANT_RELAY_LOCAL = file;
      const p = loadGrantPolicy();
      expect(p.relay.publicBase).toBe('https://relay.example.test');
      expect(p.relay.trustedProxies).toEqual(['127.0.0.1']);
      process.env.ELANOUS_GRANT_RELAY_LOCAL = join(dir, 'missing.yaml');
      expect(() => loadGrantPolicy()).toThrow(/not found/);
    } finally {
      if (prev === undefined) delete process.env.ELANOUS_GRANT_RELAY_LOCAL; else process.env.ELANOUS_GRANT_RELAY_LOCAL = prev;
    }
  });

  test('scene: the landing page reached through the proxy points the app at the public HTTPS base, not the loopback origin', async () => {
    const policy = parseGrantPolicy({ relay: { public_base: 'https://relay.example.test', trusted_proxies: ['127.0.0.1'] } });
    const w = relayWorld(policy);
    const proxy = proxyTo(w.base);
    try {
      const html = await (await as('203.0.113.10')(`http://127.0.0.1:${proxy.port}/g/${w.code}`)).text();
      expect(html).toContain(encodeURIComponent('https://relay.example.test'));
      expect(html).not.toContain(encodeURIComponent(`http://127.0.0.1:${w.server.port}`));
    } finally { proxy.stop(true); w.server.stop(true); }
  });
});
