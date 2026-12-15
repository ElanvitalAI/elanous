// ATELIER-RELAY-NAT-CLASSROOM — two-layer redeem/preview failure budget (per device + per peer total).
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { parse as parseYaml } from 'yaml';
import rawPolicy from '../../../graphs/policies/compute-grant.yaml';
import { debug } from '../../debug/log.js';
import type { LogRecord } from '../../mss/logging/record.js';
import { COMPUTE_GRANT_POLICY_PATH, parseGrantPolicy, type GrantPolicy } from './policy.js';
import { makeGrantRelay, type GrantAuditRow } from './relay.js';
import { resetLegacyPeerLimitWarningForTest, withRelayOverlay } from './relay-peer.js';
import { GrantStore } from './store.js';

const RELAY_ORIGIN = 'https://relay.test';
const CLASS_PEER = '203.0.113.40';
const PROVIDER_SECRET = 'rpa_synthetic_nat_classroom_secret_0123456789';

function makeHarness(policy: GrantPolicy, seats = 40) {
  let clock = Date.UTC(2026, 11, 16, 0, 0, 0);
  const store = new GrantStore(':memory:', () => new Date(clock));
  const audit: GrantAuditRow[] = [];
  const relay = makeGrantRelay({
    store,
    policy: () => policy,
    now: () => clock,
    adapters: {},
    keyFor: async () => PROVIDER_SECRET,
    peer: () => CLASS_PEER,
    record: (row) => audit.push(row),
  });
  const perSeatMicros = 1_000_000; // 출처: 내부 문서 `COMPUTE-GRANT` §3c sim fixture
  const grant = store.createGrant({
    label: 'NAT Classroom Credit',
    provider: 'runpod',
    secretRef: 'RUNPOD_API_KEY',
    budgetMicros: seats * perSeatMicros, // 출처: 내부 문서 `COMPUTE-GRANT` §3c sim fixture
    perSeatMicros,
    expiresAt: '2099-01-01T00:00:00.000Z',
    allow: [],
    runsPerHour: policy.defaults.runsPerSeatPerHour,
    concurrent: policy.defaults.concurrentPerSeat,
  });
  const code = store.share(grant.id, seats, null).code;
  const wrongCode = code === 'ELN-2222-2222' ? 'ELN-3333-3333' : 'ELN-2222-2222';
  const post = async (path: '/v1/grant/redeem' | '/v1/grant/preview', body: Record<string, unknown>) => {
    const res = await relay.handle(new Request(`${RELAY_ORIGIN}${path}`, {
      method: 'POST',
      body: JSON.stringify(body),
    }));
    const json = await res.json() as {
      seat?: string;
      token?: string;
      offer?: unknown;
      retryMs?: number;
      error?: { code: string; message: string };
    };
    return { status: res.status, ok: res.ok, body: json };
  };
  return {
    store,
    audit,
    code,
    wrongCode,
    now: () => clock,
    advance: (ms: number) => { clock += ms; },
    redeem: (inputCode: string, install?: string, name = 'Student') =>
      post('/v1/grant/redeem', { code: inputCode, ...(install !== undefined ? { install } : {}), name }),
    preview: (inputCode: string, install?: string) =>
      post('/v1/grant/preview', { code: inputCode, ...(install !== undefined ? { install } : {}) }),
  };
}

describe('ATELIER-RELAY-NAT-CLASSROOM — per-device and per-peer failure budgets', () => {
  test('shipped policy keeps per-device limit and sets per-peer total strictly between device limit and 40x device limit', () => {
    const policy = parseGrantPolicy(rawPolicy);
    expect(policy.relay.redeemFailPerDevicePerMin).toBeGreaterThanOrEqual(1);
    expect(policy.relay.redeemFailPerPeerPerMin).toBeGreaterThan(policy.relay.redeemFailPerDevicePerMin);
    expect(policy.relay.redeemFailPerPeerPerMin).toBeLessThan(40 * policy.relay.redeemFailPerDevicePerMin);
  });

  test('twelve devices behind one NAT each mistype once, then valid codes all redeem without rate-limiting', async () => {
    const policy = parseGrantPolicy(rawPolicy);
    const h = makeHarness(policy, 40);
    try {
      for (let i = 1; i <= 10; i++) {
        const res = await h.redeem(h.wrongCode, `class-dev-${String(i).padStart(4, '0')}`);
        expect(res.status).toBe(404);
        expect(res.body.error?.code).toBe('unknown-code');
      }
      // 11th device with the valid code must succeed (before fix: 429 rate-limited).
      const eleventhValid = await h.redeem(h.code, 'class-dev-0011');
      expect(eleventhValid.status).toBe(200);
      expect(eleventhValid.body.error?.code).toBeUndefined();
      expect(eleventhValid.body.seat).toBeTruthy();

      // Two more devices mistype (12 distinct typos total behind one NAT).
      for (let i = 12; i <= 13; i++) {
        const res = await h.redeem(h.wrongCode, `class-dev-${String(i).padStart(4, '0')}`);
        expect(res.status).toBe(404);
        expect(res.body.error?.code).toBe('unknown-code');
      }
      for (let i = 1; i <= 13; i++) {
        if (i === 11) continue;
        const res = await h.redeem(h.code, `class-dev-${String(i).padStart(4, '0')}`);
        expect(res.status).toBe(200);
        expect(res.body.seat).toBeTruthy();
      }
      expect(h.audit.some((row) => row.code === 'rate-limited')).toBe(false);
    } finally {
      h.store.close();
    }
  });

  test('one device repeating wrong codes is limited alone while neighbours behind the same NAT succeed', async () => {
    const policy = parseGrantPolicy({
      relay: { redeem_fail_per_device_per_min: 3, redeem_fail_per_peer_per_min: 10 },
    });
    const h = makeHarness(policy, 10);
    try {
      // Seed an earlier peer failure from another device at t=0 so peer oldest != noisy device oldest.
      expect((await h.redeem(h.wrongCode, 'neighbor-0001')).status).toBe(404);
      h.advance(20_000);

      for (let i = 0; i < 3; i++) {
        const wrong = await h.redeem(h.wrongCode, 'noisy-dev-0001');
        expect(wrong.status).toBe(404);
        expect(wrong.body.error?.code).toBe('unknown-code');
      }
      h.advance(5_000); // t=25_000: device window frees at t=80_000 (55_000ms), peer oldest at t=60_000 (35_000ms)
      const limited = await h.redeem(h.code, 'noisy-dev-0001');
      expect(limited.status).toBe(429);
      expect(limited.body.error?.code).toBe('rate-limited');
      expect(limited.body.retryMs).toBe(55_000);

      // Repeated hits from the already-limited device stay refused without burning the peer budget.
      for (let i = 0; i < 12; i++) {
        const again = await h.redeem(h.wrongCode, 'noisy-dev-0001');
        expect(again.status).toBe(429);
        expect(again.body.error?.code).toBe('rate-limited');
      }

      // A neighbour behind the same NAT still redeems with the valid code.
      const neighbour = await h.redeem(h.code, 'neighbor-0002');
      expect(neighbour.status).toBe(200);
      expect(neighbour.body.seat).toBeTruthy();

      const rateLimitRows = h.audit.filter((row) => row.code === 'rate-limited');
      expect(rateLimitRows.length).toBeGreaterThanOrEqual(1);
      expect(rateLimitRows[0]).toMatchObject({ event: 'redeem', outcome: 'refused', code: 'rate-limited', peer: CLASS_PEER });
      expect(JSON.stringify({ audit: h.audit, limited })).not.toContain(PROVIDER_SECRET);
    } finally {
      h.store.close();
    }
  });

  test('requests without a valid install id share the address fallback bucket without blocking devices with install ids', async () => {
    const policy = parseGrantPolicy({
      relay: { redeem_fail_per_device_per_min: 2, redeem_fail_per_peer_per_min: 6 },
    });
    const h = makeHarness(policy, 10);
    try {
      expect((await h.preview(h.wrongCode)).status).toBe(404);
      expect((await h.preview(h.wrongCode)).status).toBe(404);

      const thirdPreview = await h.preview(h.code);
      expect(thirdPreview.status).toBe(429);
      expect(thirdPreview.body.error?.code).toBe('rate-limited');
      expect(thirdPreview.body.retryMs).toBe(60_000);

      // A device with its own install id still has its own budget under the same peer.
      const deviceRedeem = await h.redeem(h.code, 'class-dev-0099');
      expect(deviceRedeem.status).toBe(200);
      expect(deviceRedeem.body.seat).toBeTruthy();
    } finally {
      h.store.close();
    }
  });

  test('rotating install ids are still capped by the per-peer total budget with peer-bucket retryMs', async () => {
    const policy = parseGrantPolicy({
      relay: { redeem_fail_per_device_per_min: 3, redeem_fail_per_peer_per_min: 5 },
    });
    const h = makeHarness(policy, 10);
    try {
      expect((await h.redeem(h.wrongCode, 'rot-dev-0001')).status).toBe(404);
      h.advance(10_000);
      for (let i = 2; i <= 5; i++) {
        const res = await h.redeem(h.wrongCode, `rot-dev-${String(i).padStart(4, '0')}`);
        expect(res.status).toBe(404);
      }
      h.advance(5_000); // t=15_000: peer oldest at t=0 frees in 45_000ms
      const blocked = await h.redeem(h.wrongCode, 'rot-dev-0006');
      expect(blocked.status).toBe(429);
      expect(blocked.body.error?.code).toBe('rate-limited');
      expect(blocked.body.retryMs).toBe(45_000);

      const blockedAudit = h.audit.at(-1);
      expect(blockedAudit).toMatchObject({ event: 'redeem', outcome: 'refused', code: 'rate-limited', peer: CLASS_PEER });
    } finally {
      h.store.close();
    }
  });

  test('successful previews and redeems are never counted against either budget', async () => {
    const policy = parseGrantPolicy({
      relay: { redeem_fail_per_device_per_min: 2, redeem_fail_per_peer_per_min: 3 },
    });
    const h = makeHarness(policy, 40);
    try {
      for (let i = 1; i <= 15; i++) {
        expect((await h.preview(h.code)).status).toBe(200);
        expect((await h.redeem(h.code, `valid-dev-${String(i).padStart(4, '0')}`)).status).toBe(200);
      }
      // Full failure budget remains untouched after 15 successful previews and 15 successful redeems.
      expect((await h.redeem(h.wrongCode, 'probe-dev-0001')).status).toBe(404);
      expect((await h.redeem(h.wrongCode, 'probe-dev-0001')).status).toBe(404);
      expect((await h.redeem(h.wrongCode, 'probe-dev-0001')).status).toBe(429);
      expect((await h.redeem(h.wrongCode, 'probe-dev-0002')).status).toBe(404);
      expect((await h.redeem(h.wrongCode, 'probe-dev-0003')).status).toBe(429);
    } finally {
      h.store.close();
    }
  });

  test('both device and peer failure windows clear after one minute', async () => {
    const policy = parseGrantPolicy({
      relay: { redeem_fail_per_device_per_min: 2, redeem_fail_per_peer_per_min: 3 },
    });
    const h = makeHarness(policy, 10);
    try {
      expect((await h.redeem(h.wrongCode, 'win-dev-0001')).status).toBe(404);
      expect((await h.redeem(h.wrongCode, 'win-dev-0001')).status).toBe(404);
      expect((await h.redeem(h.wrongCode, 'win-dev-0002')).status).toBe(404);

      h.advance(59_999);
      const stillDeviceLimited = await h.redeem(h.code, 'win-dev-0001');
      expect(stillDeviceLimited.status).toBe(429);
      expect(stillDeviceLimited.body.retryMs).toBe(1);

      const stillPeerLimited = await h.redeem(h.code, 'win-dev-0003');
      expect(stillPeerLimited.status).toBe(429);
      expect(stillPeerLimited.body.retryMs).toBe(1);

      h.advance(1); // t=60_000: window clears
      expect((await h.redeem(h.code, 'win-dev-0001')).status).toBe(200);
      expect((await h.redeem(h.code, 'win-dev-0003')).status).toBe(200);
    } finally {
      h.store.close();
    }
  });

  test('when both device and peer buckets are full and peer expires earlier, retryMs covers the later device expiry so retrying after retryMs passes', async () => {
    const policy = parseGrantPolicy({
      relay: { redeem_fail_per_device_per_min: 2, redeem_fail_per_peer_per_min: 4 },
    });
    const h = makeHarness(policy, 10);
    try {
      // t=0: two neighbours fill half the peer budget (peer oldest expires at t=60_000).
      expect((await h.redeem(h.wrongCode, 'early-nbr-0001')).status).toBe(404);
      expect((await h.redeem(h.wrongCode, 'early-nbr-0002')).status).toBe(404);

      // t=20_000: target device fills its own device bucket and completes the peer bucket (device expires at t=80_000).
      h.advance(20_000);
      expect((await h.redeem(h.wrongCode, 'late-dev-0001')).status).toBe(404);
      expect((await h.redeem(h.wrongCode, 'late-dev-0001')).status).toBe(404);

      // t=25_000: peer expires in 35_000ms (t=60_000), while device expires later in 55_000ms (t=80_000).
      h.advance(5_000);
      const limited = await h.redeem(h.code, 'late-dev-0001');
      expect(limited.status).toBe(429);
      expect(limited.body.error?.code).toBe('rate-limited');
      expect(typeof limited.body.retryMs).toBe('number');

      // Advancing by the guided retryMs must let the same device pass both limits (never a second 429).
      h.advance(limited.body.retryMs!);
      const retried = await h.redeem(h.code, 'late-dev-0001');
      expect(retried.status).toBe(200);
      expect(retried.body.seat).toBeTruthy();
      expect(limited.body.retryMs).toBe(55_000);
    } finally {
      h.store.close();
    }
  });

  test('same overlay prefers new redeem_fail_per_peer_per_min over legacy redeem_per_peer_per_min; legacy fills only when absent; packaged default stays when neither is set; warning goes to structured log once per process', () => {
    const packaged = parseYaml(readFileSync(COMPUTE_GRANT_POLICY_PATH, 'utf8'));
    const packagedDefault = parseGrantPolicy(packaged).relay.redeemFailPerPeerPerMin;
    const records: LogRecord[] = [];
    const consoleWarns: string[] = [];
    const origWarn = console.warn;
    resetLegacyPeerLimitWarningForTest();
    const unregister = debug.registerSink({
      name: 'relay-nat-legacy-limit-warn-test',
      emit: (rec) => {
        if (rec.category === 'grant.policy' && rec.event === 'legacy-peer-limit-ignored') records.push(rec);
      },
    });
    try {
      console.warn = (...args: unknown[]) => { consoleWarns.push(args.map(String).join(' ')); };

      // Packaged default only (no overlay): keeps packaged default with no warning.
      const defaultOnly = parseGrantPolicy(withRelayOverlay(packaged, null));
      expect(defaultOnly.relay.redeemFailPerPeerPerMin).toBe(packagedDefault);
      expect(defaultOnly.relay.redeemPerPeerPerMin).toBe(packagedDefault);
      expect(records).toHaveLength(0);

      // New key only in overlay: overrides packaged default with no warning.
      const newOnly = parseGrantPolicy(withRelayOverlay(packaged, {
        relay: { redeem_fail_per_device_per_min: 6, redeem_fail_per_peer_per_min: 90 },
      }));
      expect(newOnly.relay.redeemFailPerDevicePerMin).toBe(6);
      expect(newOnly.relay.redeemFailPerPeerPerMin).toBe(90);
      expect(newOnly.relay.redeemPerPeerPerMin).toBe(90);
      expect(records).toHaveLength(0);

      // Legacy key only in overlay: fills the new key slot for 1-release host compatibility and overrides packaged default.
      const legacyOnly = parseGrantPolicy(withRelayOverlay(packaged, {
        relay: { redeem_per_peer_per_min: 55 },
      }));
      expect(legacyOnly.relay.redeemFailPerPeerPerMin).toBe(55);
      expect(legacyOnly.relay.redeemPerPeerPerMin).toBe(55);
      expect(records).toHaveLength(0);

      // Both keys in the same overlay (legacy first): new key wins (120) and emits one structured warn log (no console.warn).
      const bothLegacyFirst = parseGrantPolicy(withRelayOverlay(packaged, {
        relay: { redeem_per_peer_per_min: 10, redeem_fail_per_peer_per_min: 120 },
      }));
      expect(bothLegacyFirst.relay.redeemFailPerPeerPerMin).toBe(120);
      expect(bothLegacyFirst.relay.redeemPerPeerPerMin).toBe(120);
      expect(records).toHaveLength(1);
      expect(records[0]!.level).toBe('warn');
      expect(JSON.stringify(records[0]!.data)).toContain('redeem_per_peer_per_min');
      expect(JSON.stringify(records[0]!.data)).toContain('10');
      expect(JSON.stringify(records[0]!.data)).toContain('redeem_fail_per_peer_per_min');
      expect(JSON.stringify(records[0]!.data)).toContain('120');

      // Reading a dual-key overlay a second time in the same process does not repeat the warning (S2: once per process).
      const bothNewFirst = parseGrantPolicy(withRelayOverlay(packaged, {
        relay: { redeem_fail_per_peer_per_min: 90, redeem_per_peer_per_min: 10 },
      }));
      expect(bothNewFirst.relay.redeemFailPerPeerPerMin).toBe(90);
      expect(bothNewFirst.relay.redeemPerPeerPerMin).toBe(90);

      const directBoth = parseGrantPolicy({
        relay: { redeem_per_peer_per_min: 10, redeem_fail_per_peer_per_min: 120 },
      });
      expect(directBoth.relay.redeemFailPerPeerPerMin).toBe(120);
      expect(directBoth.relay.redeemPerPeerPerMin).toBe(120);

      expect(records).toHaveLength(1);
      expect(consoleWarns).toHaveLength(0);
    } finally {
      console.warn = origWarn;
      unregister();
    }
  });

  test('S1: invalid relay rate-limit value 0 is explicitly rejected for legacy and new keys in overlays and direct policy', () => {
    const packaged = parseYaml(readFileSync(COMPUTE_GRANT_POLICY_PATH, 'utf8'));
    expect(() => parseGrantPolicy(withRelayOverlay(packaged, { relay: { redeem_per_peer_per_min: 0 } })))
      .toThrow(/redeem_per_peer_per_min.*0/);
    expect(() => parseGrantPolicy(withRelayOverlay(packaged, { relay: { redeem_fail_per_peer_per_min: 0 } })))
      .toThrow(/redeem_fail_per_peer_per_min.*0/);
    expect(() => parseGrantPolicy(withRelayOverlay(packaged, { relay: { redeem_fail_per_device_per_min: 0 } })))
      .toThrow(/redeem_fail_per_device_per_min.*0/);
    expect(() => parseGrantPolicy({ relay: { redeem_per_peer_per_min: 0 } }))
      .toThrow(/redeem_per_peer_per_min.*0/);
  });

  test('S1: invalid relay rate-limit value -1 is explicitly rejected for legacy and new keys in overlays and direct policy', () => {
    const packaged = parseYaml(readFileSync(COMPUTE_GRANT_POLICY_PATH, 'utf8'));
    expect(() => parseGrantPolicy(withRelayOverlay(packaged, { relay: { redeem_per_peer_per_min: -1 } })))
      .toThrow(/redeem_per_peer_per_min.*-1/);
    expect(() => parseGrantPolicy(withRelayOverlay(packaged, { relay: { redeem_fail_per_peer_per_min: -1 } })))
      .toThrow(/redeem_fail_per_peer_per_min.*-1/);
    expect(() => parseGrantPolicy(withRelayOverlay(packaged, { relay: { redeem_fail_per_device_per_min: -1 } })))
      .toThrow(/redeem_fail_per_device_per_min.*-1/);
    expect(() => parseGrantPolicy({ relay: { redeem_fail_per_peer_per_min: -1 } }))
      .toThrow(/redeem_fail_per_peer_per_min.*-1/);
  });

  test('S1: non-numeric relay rate-limit value "ten" is explicitly rejected for legacy and new keys in overlays and direct policy', () => {
    const packaged = parseYaml(readFileSync(COMPUTE_GRANT_POLICY_PATH, 'utf8'));
    expect(() => parseGrantPolicy(withRelayOverlay(packaged, { relay: { redeem_per_peer_per_min: 'ten' } })))
      .toThrow(/redeem_per_peer_per_min.*ten/);
    expect(() => parseGrantPolicy(withRelayOverlay(packaged, { relay: { redeem_fail_per_peer_per_min: 'ten' } })))
      .toThrow(/redeem_fail_per_peer_per_min.*ten/);
    expect(() => parseGrantPolicy(withRelayOverlay(packaged, { relay: { redeem_fail_per_device_per_min: 'ten' } })))
      .toThrow(/redeem_fail_per_device_per_min.*ten/);
    expect(() => parseGrantPolicy({ relay: { redeem_fail_per_device_per_min: 'ten' } }))
      .toThrow(/redeem_fail_per_device_per_min.*ten/);
  });

  test('R1: device capped at device limit stays 429 (retryMs > 0) after 10,001+ fake install id failures across other peers trigger cleanup', async () => {
    const policy = parseGrantPolicy({
      relay: { redeem_fail_per_device_per_min: 2, redeem_fail_per_peer_per_min: 10 },
    });
    const clock = Date.UTC(2026, 11, 16, 2, 0, 0);
    const store = new GrantStore(':memory:', () => new Date(clock));
    const audit: GrantAuditRow[] = [];
    let currentPeer = CLASS_PEER;
    const relay = makeGrantRelay({
      store,
      policy: () => policy,
      now: () => clock,
      adapters: {},
      keyFor: async () => PROVIDER_SECRET,
      peer: () => currentPeer,
      record: (row) => audit.push(row),
    });
    const perSeatMicros = 1_000_000; // 출처: 내부 문서 `COMPUTE-GRANT` §3c sim fixture
    const grant = store.createGrant({
      label: 'NAT Clear Guard Credit',
      provider: 'runpod',
      secretRef: 'RUNPOD_API_KEY',
      budgetMicros: 10 * perSeatMicros, // 출처: 내부 문서 `COMPUTE-GRANT` §3c sim fixture
      perSeatMicros,
      expiresAt: '2099-01-01T00:00:00.000Z',
      allow: [],
      runsPerHour: policy.defaults.runsPerSeatPerHour,
      concurrent: policy.defaults.concurrentPerSeat,
    });
    const code = store.share(grant.id, 10, null).code;
    const wrongCode = code === 'ELN-2222-2222' ? 'ELN-3333-3333' : 'ELN-2222-2222';
    const postPreview = async (peerIp: string, inputCode: string, install: string) => {
      currentPeer = peerIp;
      const res = await relay.handle(new Request(`${RELAY_ORIGIN}/v1/grant/preview`, {
        method: 'POST',
        body: JSON.stringify({ code: inputCode, install }),
      }));
      const body = await res.json() as { retryMs?: number; error?: { code: string } };
      return { status: res.status, code: body.error?.code, retryMs: body.retryMs };
    };
    try {
      // Device A hits its per-device cap (2/2) while peer total is still low (2/10).
      expect((await postPreview(CLASS_PEER, wrongCode, 'target-dev-0001')).status).toBe(404);
      expect((await postPreview(CLASS_PEER, wrongCode, 'target-dev-0001')).status).toBe(404);
      const cappedBeforeFlood = await postPreview(CLASS_PEER, code, 'target-dev-0001');
      expect(cappedBeforeFlood.status).toBe(429);
      expect(cappedBeforeFlood.code).toBe('rate-limited');
      expect(cappedBeforeFlood.retryMs).toBeGreaterThan(0);

      // Flood 10,002 uncapped fake install ids across multiple peers to force failure-map eviction.
      for (let i = 0; i < 10_002; i++) {
        const peerIndex = Math.floor(i / 3);
        const floodPeer = `198.51.${Math.floor(peerIndex / 256)}.${peerIndex % 256}`;
        const res = await postPreview(floodPeer, 'bad', `flood-dev-${String(i).padStart(5, '0')}`);
        expect(res.status).toBe(404);
      }

      // Device A's capped bucket must NEVER be evicted: its next request is still 429 with retryMs > 0.
      const cappedAfterFlood = await postPreview(CLASS_PEER, code, 'target-dev-0001');
      expect(cappedAfterFlood.status).toBe(429);
      expect(cappedAfterFlood.code).toBe('rate-limited');
      expect(cappedAfterFlood.retryMs).toBeGreaterThan(0);

      // Neighbour behind the same NAT is unaffected (peer total is still 2/10).
      expect((await postPreview(CLASS_PEER, code, 'target-dev-0002')).status).toBe(200);
    } finally {
      store.close();
    }
  });

  test('R1: when deviceFailures is 100% saturated with capped buckets, new devices fall back to peer budget with zero bypass and peerFailures also preserves capped peers', async () => {
    const policy = parseGrantPolicy({
      relay: { redeem_fail_per_device_per_min: 1, redeem_fail_per_peer_per_min: 5 },
    });
    const clock = Date.UTC(2026, 11, 16, 3, 0, 0);
    const store = new GrantStore(':memory:', () => new Date(clock));
    let currentPeer = CLASS_PEER;
    const relay = makeGrantRelay({
      store,
      policy: () => policy,
      now: () => clock,
      adapters: {},
      keyFor: async () => PROVIDER_SECRET,
      peer: () => currentPeer,
      record: () => {},
    });
    const perSeatMicros = 1_000_000; // 출처: 내부 문서 `COMPUTE-GRANT` §3c sim fixture
    const grant = store.createGrant({
      label: 'NAT Saturated Guard Credit',
      provider: 'runpod',
      secretRef: 'RUNPOD_API_KEY',
      budgetMicros: 10 * perSeatMicros, // 출처: 내부 문서 `COMPUTE-GRANT` §3c sim fixture
      perSeatMicros,
      expiresAt: '2099-01-01T00:00:00.000Z',
      allow: [],
      runsPerHour: policy.defaults.runsPerSeatPerHour,
      concurrent: policy.defaults.concurrentPerSeat,
    });
    const code = store.share(grant.id, 10, null).code;
    const postPreview = async (peerIp: string, inputCode: string, install: string) => {
      currentPeer = peerIp;
      const res = await relay.handle(new Request(`${RELAY_ORIGIN}/v1/grant/preview`, {
        method: 'POST',
        body: JSON.stringify({ code: inputCode, install }),
      }));
      const body = await res.json() as { retryMs?: number; error?: { code: string } };
      return { status: res.status, code: body.error?.code, retryMs: body.retryMs };
    };
    try {
      // Fill all 10,000 deviceFailures slots with CAPPED device buckets (deviceLimit=1).
      for (let i = 0; i < 10_000; i++) {
        const peerIndex = Math.floor(i / 4);
        const floodPeer = `198.51.${Math.floor(peerIndex / 256)}.${peerIndex % 256}`;
        expect((await postPreview(floodPeer, 'bad', `cap-dev-${String(i).padStart(5, '0')}`)).status).toBe(404);
      }

      // First capped device is still capped.
      const firstStillCapped = await postPreview('198.51.0.0', code, 'cap-dev-00000');
      expect(firstStillCapped.status).toBe(429);
      expect(firstStillCapped.retryMs).toBeGreaterThan(0);

      // A new peer's new device fails once: no new device bucket is created; failure is counted in peer bucket.
      const freshPeer = '203.0.113.88';
      expect((await postPreview(freshPeer, 'bad', 'sat-new-0001')).status).toBe(404);

      // Next request from that device (or another id on the same peer while saturated) is conservatively 429 (zero bypass).
      const blockedSame = await postPreview(freshPeer, code, 'sat-new-0001');
      expect(blockedSame.status).toBe(429);
      expect(blockedSame.code).toBe('rate-limited');
      expect(blockedSame.retryMs).toBeGreaterThan(0);

      // Original capped device is still 429 even after saturated overflow attempts.
      const firstAgain = await postPreview('198.51.0.0', code, 'cap-dev-00000');
      expect(firstAgain.status).toBe(429);
      expect(firstAgain.retryMs).toBeGreaterThan(0);
    } finally {
      store.close();
    }
  });

  test('R1: peerFailures overflow preserves capped peer buckets instead of clearing the map', async () => {
    const policy = parseGrantPolicy({
      relay: { redeem_fail_per_device_per_min: 2, redeem_fail_per_peer_per_min: 2 },
    });
    const clock = Date.UTC(2026, 11, 16, 4, 0, 0);
    const store = new GrantStore(':memory:', () => new Date(clock));
    let currentPeer = CLASS_PEER;
    const relay = makeGrantRelay({
      store,
      policy: () => policy,
      now: () => clock,
      adapters: {},
      keyFor: async () => PROVIDER_SECRET,
      peer: () => currentPeer,
      record: () => {},
    });
    const perSeatMicros = 1_000_000; // 출처: 내부 문서 `COMPUTE-GRANT` §3c sim fixture
    const grant = store.createGrant({
      label: 'NAT Peer Cap Guard Credit',
      provider: 'runpod',
      secretRef: 'RUNPOD_API_KEY',
      budgetMicros: 10 * perSeatMicros, // 출처: 내부 문서 `COMPUTE-GRANT` §3c sim fixture
      perSeatMicros,
      expiresAt: '2099-01-01T00:00:00.000Z',
      allow: [],
      runsPerHour: policy.defaults.runsPerSeatPerHour,
      concurrent: policy.defaults.concurrentPerSeat,
    });
    const code = store.share(grant.id, 10, null).code;
    const postPreview = async (peerIp: string, inputCode: string, install: string) => {
      currentPeer = peerIp;
      const res = await relay.handle(new Request(`${RELAY_ORIGIN}/v1/grant/preview`, {
        method: 'POST',
        body: JSON.stringify({ code: inputCode, install }),
      }));
      const body = await res.json() as { retryMs?: number; error?: { code: string } };
      return { status: res.status, code: body.error?.code, retryMs: body.retryMs };
    };
    try {
      // CLASS_PEER hits its peer cap (2/2) via two separate devices (each device only 1/2).
      expect((await postPreview(CLASS_PEER, 'bad', 'peer-dev-0001')).status).toBe(404);
      expect((await postPreview(CLASS_PEER, 'bad', 'peer-dev-0002')).status).toBe(404);
      expect((await postPreview(CLASS_PEER, code, 'peer-dev-0003')).status).toBe(429);

      // Flood 10,002 distinct peers (each uncapped at 1/2) to trigger peerFailures overflow eviction.
      for (let i = 0; i < 10_002; i++) {
        const floodPeer = `198.18.${Math.floor(i / 256)}.${i % 256}`;
        expect((await postPreview(floodPeer, 'bad', `peer-flood-${String(i).padStart(5, '0')}`)).status).toBe(404);
      }

      // CLASS_PEER's capped peer bucket must survive eviction.
      const stillPeerCapped = await postPreview(CLASS_PEER, code, 'peer-dev-0004');
      expect(stillPeerCapped.status).toBe(429);
      expect(stillPeerCapped.code).toBe('rate-limited');
      expect(stillPeerCapped.retryMs).toBeGreaterThan(0);
    } finally {
      store.close();
    }
  });
});
