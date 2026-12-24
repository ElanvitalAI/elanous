import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { debug } from '../../../debug/log.js';
import type { LogRecord } from '../../../mss/logging/record.js';
import { COMPUTE_GRANT_POLICY_PATH, parseGrantPolicy } from '../../../kit/compute-grant/policy.js';
import { resetLegacyPeerLimitWarningForTest, withRelayOverlay } from '../../../kit/compute-grant/relay-peer.js';
import { makeGrantRelay, REFUSAL_TEXT, type GrantAuditRow } from '../../../kit/compute-grant/relay.js';
import { GrantStore } from '../../../kit/compute-grant/store.js';
import { SIMKIT_METRIC_EVENT } from '../../simkit/receipt.js';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';
import {
  ATTEMPT_DEVICES,
  createRelayLoad40World,
  SEAT_COUNT,
  seededRandom,
} from './atelier-relay-load-40.js';

const SCENE_ID = 'ATELIER-RELAY-NAT-CLASSROOM';
const RELAY_ORIGIN = 'https://relay.test';
const RETRY_CLASS_PEER = '203.0.113.41';
const OVERLAY_CLASS_PEER = '203.0.113.42';
const ONE_MINUTE_MS = 60_000; // not-policy: unit conversion for per-minute window
const TYPO_DEVICES = 12; // not-policy: synthetic classroom mistype count (> per-device cap 10)

export interface RelayNatClassroomOptions {
  root?: string;
  random?: () => number;
}

export interface RelayNatClassroomResult {
  seatsConfigured: number;
  devicesAttempted: number;
  deviceFailLimit: number;
  peerFailLimit: number;
  typoAttempts: number;
  typoUnknownCodeOk: number;
  noisyDeviceUnknownOk: number;
  noisyDeviceRefusalStatus: number | null;
  noisyDeviceRefusalCode: string | null;
  noisyDeviceRetryMs: number | null;
  redeemOk: number;
  redeemRefused: number;
  redeemRefusalStatus: number | null;
  redeemRefusalCode: string | null;
  redeemRefusalMessage: string | null;
  seatsByGrant: { llm: number; meshy: number; higgsfield: number };
  rotatingUnknownOk: number;
  rotatingRefusalStatus: number | null;
  rotatingRefusalCode: string | null;
  rotatingRetryMs: number | null;
  retryEarlyPeerFails: number;
  retryLateDeviceFails: number;
  retryBlockedStatus: number | null;
  retryBlockedCode: string | null;
  retryGuidedMs: number | null;
  retryMinExpectedMs: number;
  retryAfterGuideStatus: number | null;
  overlayExpectedPeerLimit: number;
  overlayResolvedPeerLimit: number;
  overlayWarnObserved: boolean;
  overlayExpectedTypos: number;
  overlayTyposUnknownOk: number;
  overlayNextValidStatus: number | null;
  overlayNextValidCode: string | null;
  overlayNextValidHasSeat: boolean;
  overlayPeerUnknown: number;
  overlayPeerBlockedStatus: number;
  overlayPeerBlockedCode: string | null;
  overlayDeviceUnknown: number;
  overlayDeviceBlockedStatus: number;
  overlayDeviceBlockedCode: string | null;
  rateLimitedAuditCount: number;
  secretFree: boolean;
}

interface RedeemJson {
  offer?: unknown;
  seat?: string;
  token?: string;
  seats?: Array<{ token: string; badge: { provider: string } }>;
  missing?: Array<{ provider: string; code: string }>;
  retryMs?: number;
  error?: { code: string; message: string };
}

export async function runRelayNatClassroom(opts: RelayNatClassroomOptions = {}): Promise<RelayNatClassroomResult> {
  const ownedRoot = !opts.root;
  const root = opts.root ?? mkdtempSync(join(tmpdir(), 'atelier-relay-nat-classroom-'));
  const random = opts.random ?? seededRandom(1);
  let world: ReturnType<typeof createRelayLoad40World> | undefined;

  try {
    mkdirSync(root, { recursive: true });
    world = createRelayLoad40World({
      root,
      random,
      jitterMs: 0,
      holdFirst3d: false,
      inject429: false,
    });
    const {
      store,
      relay,
      policy,
      classCode,
      primaryGrantId,
      meshyGrantId,
      videoGrantId,
      audit,
      secrets,
    } = world;

    const deviceFailLimit = policy.relay.redeemFailPerDevicePerMin;
    const peerFailLimit = policy.relay.redeemFailPerPeerPerMin;
    const wrongCode = classCode === 'ELN-2222-2222' ? 'ELN-3333-3333' : 'ELN-2222-2222';

    const postRedeem = async (code: string, install: string, name: string) => {
      const res = await relay.handle(new Request(`${RELAY_ORIGIN}/v1/grant/redeem`, {
        method: 'POST',
        body: JSON.stringify({ code, install, name }),
      }));
      const body = await res.json() as RedeemJson;
      return { status: res.status, ok: res.ok, body };
    };

    // Phase 1: 12 classroom devices behind the same NAT address each mistype the code once.
    let typoUnknownCodeOk = 0;
    for (let i = 1; i <= TYPO_DEVICES; i++) {
      const r = await postRedeem(wrongCode, `nurion-nat-${String(i).padStart(4, '0')}`, `Student ${i}`);
      if (r.status === 404 && r.body.error?.code === 'unknown-code') typoUnknownCodeOk++;
    }

    // Phase 2: One noisy neighbour repeats wrong codes and hits the per-device limit alone.
    let noisyDeviceUnknownOk = 0;
    for (let i = 0; i < deviceFailLimit; i++) {
      const r = await postRedeem(wrongCode, 'nurion-nat-noisy', 'Noisy Student');
      if (r.status === 404 && r.body.error?.code === 'unknown-code') noisyDeviceUnknownOk++;
    }
    const noisyBlocked = await postRedeem(wrongCode, 'nurion-nat-noisy', 'Noisy Student');

    // Phase 3: All 41 classroom devices (including the 12 that mistyped) concurrently redeem the valid code.
    const deviceOrder = Array.from({ length: ATTEMPT_DEVICES }, (_, i) => i);
    for (let i = deviceOrder.length - 1; i > 0; i--) {
      const j = Math.floor(random() * (i + 1));
      [deviceOrder[i], deviceOrder[j]] = [deviceOrder[j]!, deviceOrder[i]!];
    }

    const redeemResponses = await Promise.all(
      deviceOrder.map((device) =>
        postRedeem(classCode, `nurion-nat-${String(device + 1).padStart(4, '0')}`, `Student ${device + 1}`),
      ),
    );

    let redeemOk = 0;
    let redeemRefused = 0;
    let redeemRefusalStatus: number | null = null;
    let redeemRefusalCode: string | null = null;
    let redeemRefusalMessage: string | null = null;
    const allTokens: string[] = [];

    for (const r of redeemResponses) {
      if (r.ok && r.body.seats?.length === 3 && !r.body.missing?.length) {
        redeemOk++;
        for (const s of r.body.seats) allTokens.push(s.token);
      } else {
        redeemRefused++;
        redeemRefusalStatus ??= r.status;
        redeemRefusalCode ??= r.body.error?.code ?? `http-${r.status}`;
        redeemRefusalMessage ??= r.body.error?.message ?? null;
      }
    }

    // Phase 4: Rotating install ids from the same NAT address still hit the per-peer total ceiling.
    const usedPeerFailures = typoUnknownCodeOk + noisyDeviceUnknownOk + redeemRefused;
    const remainingPeerBudget = Math.max(0, peerFailLimit - usedPeerFailures);
    let rotatingUnknownOk = 0;
    for (let i = 1; i <= remainingPeerBudget; i++) {
      const r = await postRedeem(wrongCode, `nurion-rot-${String(i).padStart(4, '0')}`, `Rotator ${i}`);
      if (r.status === 404 && r.body.error?.code === 'unknown-code') rotatingUnknownOk++;
    }
    const rotatingBlocked = await postRedeem(wrongCode, 'nurion-rot-overflow', 'Rotator Overflow');

    // Phase 5 (R1): When both peer and device buckets are full and peer expires earlier,
    // retrying the same device after the guided retryMs passes both limits (never a second 429).
    let retryClock = Date.UTC(2026, 11, 16, 1, 0, 0);
    const retryRelay = makeGrantRelay({
      store,
      policy: () => policy,
      adapters: {},
      keyFor: async () => null,
      peer: () => RETRY_CLASS_PEER,
      record: (row) => audit.push(row),
      now: () => retryClock,
    });
    const postRetryPreview = async (code: string, install: string) => {
      const res = await retryRelay.handle(new Request(`${RELAY_ORIGIN}/v1/grant/preview`, {
        method: 'POST',
        body: JSON.stringify({ code, install }),
      }));
      const body = await res.json() as RedeemJson;
      return { status: res.status, ok: res.ok, body };
    };
    const earlyPeerTarget = Math.max(0, peerFailLimit - deviceFailLimit);
    let retryEarlyPeerFails = 0;
    for (let i = 1; i <= earlyPeerTarget; i++) {
      const r = await postRetryPreview(wrongCode, `nurion-early-${String(i).padStart(4, '0')}`);
      if (r.status === 404 && r.body.error?.code === 'unknown-code') retryEarlyPeerFails++;
    }
    const deviceOffsetMs = Math.floor(ONE_MINUTE_MS / 3);
    const probeLagMs = Math.floor(ONE_MINUTE_MS / 12);
    retryClock += deviceOffsetMs;
    let retryLateDeviceFails = 0;
    for (let i = 0; i < deviceFailLimit; i++) {
      const r = await postRetryPreview(wrongCode, 'nurion-late-dev');
      if (r.status === 404 && r.body.error?.code === 'unknown-code') retryLateDeviceFails++;
    }
    retryClock += probeLagMs;
    const retryBlocked = await postRetryPreview(classCode, 'nurion-late-dev');
    const retryGuidedMs = typeof retryBlocked.body.retryMs === 'number' ? retryBlocked.body.retryMs : null;
    const retryMinExpectedMs = ONE_MINUTE_MS - probeLagMs;
    if (retryGuidedMs && retryGuidedMs > 0) retryClock += retryGuidedMs;
    const retryAfterGuide = await postRetryPreview(classCode, 'nurion-late-dev');

    // Phase 6 (r3 R1 · r4 S2): Same overlay containing both legacy redeem_per_peer_per_min and new redeem_fail_per_peer_per_min —
    // new key wins over legacy in the same layer, logs once per process via first-class structured log, and after legacy-cap distinct-device typos the next device redeems 200.
    const packagedRaw = parseYaml(readFileSync(COMPUTE_GRANT_POLICY_PATH, 'utf8'));
    const dualOverlay = {
      relay: {
        redeem_per_peer_per_min: deviceFailLimit,
        redeem_fail_per_peer_per_min: peerFailLimit + deviceFailLimit,
      },
    };
    const overlayWarnRecords: LogRecord[] = [];
    resetLegacyPeerLimitWarningForTest();
    const unregisterWarnSink = debug.registerSink({
      name: 'sim-relay-nat-classroom-legacy-limit-warn',
      emit: (rec) => {
        if (rec.category === 'grant.policy' && rec.event === 'legacy-peer-limit-ignored') overlayWarnRecords.push(rec);
      },
    });
    let dualPolicy;
    try {
      dualPolicy = parseGrantPolicy(withRelayOverlay(packagedRaw, dualOverlay));
      parseGrantPolicy(withRelayOverlay(packagedRaw, dualOverlay));
    } finally {
      unregisterWarnSink();
    }
    const overlayExpectedPeerLimit = dualOverlay.relay.redeem_fail_per_peer_per_min;
    const overlayResolvedPeerLimit = dualPolicy.relay.redeemFailPerPeerPerMin;
    const overlayExpectedTypos = dualOverlay.relay.redeem_per_peer_per_min;
    const overlayWarnObserved = overlayWarnRecords.length === 1
      && overlayWarnRecords[0]!.level === 'warn'
      && JSON.stringify(overlayWarnRecords[0]!.data).includes('redeem_per_peer_per_min')
      && JSON.stringify(overlayWarnRecords[0]!.data).includes(String(dualOverlay.relay.redeem_per_peer_per_min))
      && JSON.stringify(overlayWarnRecords[0]!.data).includes(String(dualOverlay.relay.redeem_fail_per_peer_per_min));
    const primaryGrant = store.grant(primaryGrantId)!;
    const overlayGrant = store.createGrant({
      label: primaryGrant.label,
      provider: 'runpod',
      secretRef: primaryGrant.secret_ref,
      budgetMicros: primaryGrant.per_seat_micros,
      perSeatMicros: primaryGrant.per_seat_micros,
      expiresAt: primaryGrant.expires_at,
      allow: [],
      runsPerHour: policy.defaults.runsPerSeatPerHour,
      concurrent: policy.defaults.concurrentPerSeat,
    });
    const overlayCode = store.share(overlayGrant.id, 1, null).code;
    const overlayWrongCode = overlayCode === wrongCode
      ? (overlayCode === 'ELN-2222-2222' ? 'ELN-3333-3333' : 'ELN-2222-2222')
      : wrongCode;
    const overlayRelay = makeGrantRelay({
      store,
      policy: () => dualPolicy,
      adapters: {},
      keyFor: async () => null,
      peer: () => OVERLAY_CLASS_PEER,
      record: (row) => audit.push(row),
    });
    const postOverlayRedeem = async (code: string, install: string, name: string) => {
      const res = await overlayRelay.handle(new Request(`${RELAY_ORIGIN}/v1/grant/redeem`, {
        method: 'POST',
        body: JSON.stringify({ code, install, name }),
      }));
      const body = await res.json() as RedeemJson;
      return { status: res.status, ok: res.ok, body };
    };
    let overlayTyposUnknownOk = 0;
    for (let i = 1; i <= overlayExpectedTypos; i++) {
      const r = await postOverlayRedeem(overlayWrongCode, `nurion-ovl-${String(i).padStart(4, '0')}`, `Overlay Student ${i}`);
      if (r.status === 404 && r.body.error?.code === 'unknown-code') overlayTyposUnknownOk++;
    }
    const overlayNextValid = await postOverlayRedeem(
      overlayCode,
      `nurion-ovl-${String(overlayExpectedTypos + 1).padStart(4, '0')}`,
      `Overlay Student ${overlayExpectedTypos + 1}`,
    );
    if (overlayNextValid.body.token) allTokens.push(overlayNextValid.body.token);

    // Exercise the configured peer ceiling, not just its parsed value. The
    // successful redemption above is deliberately not part of this budget.
    let overlayPeerUnknown = overlayTyposUnknownOk;
    for (let i = overlayExpectedTypos; i < overlayExpectedPeerLimit; i++) {
      const response = await postOverlayRedeem(overlayWrongCode, `overlay-peer-${String(i).padStart(4, '0')}`, 'Student');
      if (response.status === 404 && response.body.error?.code === 'unknown-code') overlayPeerUnknown++;
    }
    const overlayPeerBlocked = await postOverlayRedeem(overlayWrongCode, 'overlay-peer-overflow', 'Student');

    // A fresh relay isolates the device limit from the already-full peer bucket.
    const deviceOverride = 2;
    const devicePolicy = parseGrantPolicy(withRelayOverlay(packagedRaw, {
      relay: { redeem_fail_per_device_per_min: deviceOverride },
    }));
    const deviceRelay = makeGrantRelay({
      store, policy: () => devicePolicy, adapters: {}, keyFor: async () => null,
      peer: () => '203.0.113.43', record: (row) => audit.push(row),
    });
    const postDevice = async () => {
      const response = await deviceRelay.handle(new Request(`${RELAY_ORIGIN}/v1/grant/redeem`, {
        method: 'POST', body: JSON.stringify({ code: overlayWrongCode, install: 'overlay-device-0001', name: 'Student' }),
      }));
      return { status: response.status, body: await response.json() as RedeemJson };
    };
    let overlayDeviceUnknown = 0;
    for (let i = 0; i < deviceOverride; i++) {
      const response = await postDevice();
      if (response.status === 404 && response.body.error?.code === 'unknown-code') overlayDeviceUnknown++;
    }
    const overlayDeviceBlocked = await postDevice();

    const seatsByGrant = {
      llm: store.seats(primaryGrantId).length,
      meshy: store.seats(meshyGrantId).length,
      higgsfield: store.seats(videoGrantId).length,
    };
    const rateLimitedAuditCount = audit.filter((row) => row.outcome === 'refused' && row.code === 'rate-limited').length;

    const dbDump = store.db.serialize().toString('latin1');
    const auditJson = JSON.stringify(audit);
    const secretFree = ![...secrets, ...allTokens].some(
      (secret) => dbDump.includes(secret) || auditJson.includes(secret),
    );

    return {
      seatsConfigured: SEAT_COUNT,
      devicesAttempted: ATTEMPT_DEVICES,
      deviceFailLimit,
      peerFailLimit,
      typoAttempts: TYPO_DEVICES,
      typoUnknownCodeOk,
      noisyDeviceUnknownOk,
      noisyDeviceRefusalStatus: noisyBlocked.status,
      noisyDeviceRefusalCode: noisyBlocked.body.error?.code ?? null,
      noisyDeviceRetryMs: typeof noisyBlocked.body.retryMs === 'number' ? noisyBlocked.body.retryMs : null,
      redeemOk,
      redeemRefused,
      redeemRefusalStatus,
      redeemRefusalCode,
      redeemRefusalMessage,
      seatsByGrant,
      rotatingUnknownOk,
      rotatingRefusalStatus: rotatingBlocked.status,
      rotatingRefusalCode: rotatingBlocked.body.error?.code ?? null,
      rotatingRetryMs: typeof rotatingBlocked.body.retryMs === 'number' ? rotatingBlocked.body.retryMs : null,
      retryEarlyPeerFails,
      retryLateDeviceFails,
      retryBlockedStatus: retryBlocked.status,
      retryBlockedCode: retryBlocked.body.error?.code ?? null,
      retryGuidedMs,
      retryMinExpectedMs,
      retryAfterGuideStatus: retryAfterGuide.status,
      overlayExpectedPeerLimit,
      overlayResolvedPeerLimit,
      overlayWarnObserved,
      overlayExpectedTypos,
      overlayTyposUnknownOk,
      overlayNextValidStatus: overlayNextValid.status,
      overlayNextValidCode: overlayNextValid.body.error?.code ?? null,
      overlayNextValidHasSeat: Boolean(overlayNextValid.body.seat),
      overlayPeerUnknown,
      overlayPeerBlockedStatus: overlayPeerBlocked.status,
      overlayPeerBlockedCode: overlayPeerBlocked.body.error?.code ?? null,
      overlayDeviceUnknown,
      overlayDeviceBlockedStatus: overlayDeviceBlocked.status,
      overlayDeviceBlockedCode: overlayDeviceBlocked.body.error?.code ?? null,
      rateLimitedAuditCount,
      secretFree,
    };
  } finally {
    world?.store.close();
    if (ownedRoot) rmSync(root, { recursive: true, force: true });
  }
}

// Each sealed event owns a fresh relay and store; no case decides a product response.
async function sealedClassroomCases(root: string): Promise<string[]> {
  const classEvent = async (tag: string, count: number) => {
    const dir = join(root, tag);
    mkdirSync(dir, { recursive: true });
    const w = createRelayLoad40World({ root: dir, random: seededRandom(1), jitterMs: 0, holdFirst3d: false, inject429: false });
    const wrong = w.classCode === 'ELN-2222-2222' ? 'ELN-3333-3333' : 'ELN-2222-2222';
    const post = async (code: string, i: number) => {
      const response = await w.relay.handle(new Request(`${RELAY_ORIGIN}/v1/grant/redeem`, {
        method: 'POST', body: JSON.stringify({ code, install: `sealed-class-${String(i).padStart(4, '0')}`, name: `Student ${i}` }),
      }));
      const body = await response.json() as RedeemJson;
      return response.status === 200 ? (body.seats?.length === 3 && !body.missing?.length ? 200 : 'incomplete-seats') : response.status;
    };
    try {
      const typos = [];
      for (let i = 0; i < 12; i++) typos.push(await post(wrong, i));
      const redemptions = [];
      for (let i = 0; i < count; i++) redemptions.push(await post(w.classCode, i));
      return { typos, redemptions };
    } finally { w.store.close(); }
  };

  const withSimpleRelay = async (event: (h: {
    post: (code: string, install: string) => Promise<{ status: number; code: string | null; seat: boolean }>;
    good: string; bad: string; advance: (ms: number) => void; audit: GrantAuditRow[];
  }) => Promise<unknown>) => {
    let clock = Date.UTC(2026, 11, 16);
    const store = new GrantStore(':memory:', () => new Date(clock));
    const raw = parseYaml(readFileSync(COMPUTE_GRANT_POLICY_PATH, 'utf8'));
    const policy = parseGrantPolicy(withRelayOverlay(raw, { relay: { redeem_fail_per_device_per_min: 3, redeem_fail_per_peer_per_min: 20 } }));
    const audit: GrantAuditRow[] = [];
    const relay = makeGrantRelay({ store, policy: () => policy, adapters: {}, keyFor: async () => null,
      peer: () => '203.0.113.40', now: () => clock, record: row => audit.push(row) });
    const grant = store.createGrant({ label: 'Class', provider: 'runpod', secretRef: 'SYNTHETIC', budgetMicros: 40_000_000,
      perSeatMicros: 1_000_000, expiresAt: '2099-01-01T00:00:00.000Z', allow: [],
      runsPerHour: policy.defaults.runsPerSeatPerHour, concurrent: policy.defaults.concurrentPerSeat });
    const good = store.share(grant.id, 40, null).code;
    const bad = good === 'ELN-2222-2222' ? 'ELN-3333-3333' : 'ELN-2222-2222';
    const post = async (code: string, install: string) => {
      const response = await relay.handle(new Request(`${RELAY_ORIGIN}/v1/grant/redeem`, {
        method: 'POST', body: JSON.stringify({ code, install, name: 'Student' }),
      }));
      const body = await response.json() as RedeemJson;
      return { status: response.status, code: body.error?.code ?? null, seat: Boolean(body.seat) };
    };
    try { return await event({ post, good, bad, advance: ms => { clock += ms; }, audit }); }
    finally { store.close(); }
  };
  const valid = { status: 200, code: null, seat: true };
  const wrong = { status: 404, code: 'unknown-code', seat: false };
  const limited = { status: 429, code: 'rate-limited', seat: false };
  const noisy = () => withSimpleRelay(async h => {
    const attempts = [];
    for (let i = 0; i < 3; i++) attempts.push(await h.post(h.bad, 'noisy-device-0001'));
    return [attempts, await h.post(h.good, 'noisy-device-0001'), await h.post(h.good, 'neighbor-device-0001')];
  });
  const rotating = () => withSimpleRelay(async h => {
    const attempts = [];
    for (let i = 0; i < 20; i++) attempts.push(await h.post(h.bad, `rotate-device-${String(i).padStart(4, '0')}`));
    return [attempts, await h.post(h.good, 'rotate-device-overflow')];
  });
  const rows: Array<{ part: string; event: () => Promise<unknown>; expect: unknown }> = [
    { part: 'C1.1 forty class devices redeem', event: () => classEvent('c11', 40), expect: { typos: Array(12).fill(404), redemptions: Array(40).fill(200) } },
    { part: 'C1.2 guessing device refused alone', event: noisy, expect: [Array(3).fill(wrong), limited, valid] },
    { part: 'C1.3 rotating IDs hit address budget', event: rotating, expect: [Array(20).fill(wrong), limited] },
    { part: 'E1.1 twelve mistyping devices redeem', event: () => classEvent('e11', 12), expect: { typos: Array(12).fill(404), redemptions: Array(12).fill(200) } },
    { part: 'E1.2 repeating device limited alone', event: noisy, expect: [Array(3).fill(wrong), limited, valid] },
    { part: 'E1.3 rotating install IDs limited', event: rotating, expect: [Array(20).fill(wrong), limited] },
    { part: 'E1.4 successes do not consume budgets', event: () => withSimpleRelay(async h => {
      const successes = [];
      for (let i = 0; i < 5; i++) successes.push(await h.post(h.good, `success-device-${String(i).padStart(4, '0')}`));
      const device = [];
      for (let i = 0; i < 3; i++) device.push(await h.post(h.bad, 'success-device-0000'));
      const deviceBlocked = await h.post(h.good, 'success-device-0000');
      const peer = [];
      for (let i = 0; i < 17; i++) peer.push(await h.post(h.bad, `peer-device-${String(i).padStart(4, '0')}`));
      return [successes, device, deviceBlocked, peer, await h.post(h.good, 'peer-device-overflow')];
    }), expect: [Array(5).fill(valid), Array(3).fill(wrong), limited, Array(17).fill(wrong), limited] },
    { part: 'E1.5 window expires after one minute', event: () => withSimpleRelay(async h => {
      const attempts = [];
      for (let i = 0; i < 3; i++) attempts.push(await h.post(h.bad, 'clock-device-0001'));
      h.advance(59_999);
      const before = await h.post(h.good, 'clock-device-0001');
      h.advance(1);
      return [attempts, before, await h.post(h.good, 'clock-device-0001')];
    }), expect: [Array(3).fill(wrong), limited, valid] },
    { part: 'E1.6 rate limited audit', event: () => withSimpleRelay(async h => {
      const attempts = [];
      for (let i = 0; i < 3; i++) attempts.push(await h.post(h.bad, 'audit-device-0001'));
      const refused = await h.post(h.good, 'audit-device-0001');
      return [attempts, refused, h.audit.filter(a => a.event === 'redeem' && a.outcome === 'refused' && a.code === 'rate-limited').length];
    }), expect: [Array(3).fill(wrong), limited, 1] },
    { part: 'U1.1 forty devices use real relay', event: () => classEvent('u11', 40), expect: { typos: Array(12).fill(404), redemptions: Array(40).fill(200) } },
  ];
  const firstDifference = (expected: unknown, observed: unknown, path = 'result'): string | null => {
    if (JSON.stringify(expected) === JSON.stringify(observed)) return null;
    if (Array.isArray(expected) && Array.isArray(observed)) {
      if (expected.length !== observed.length) return `${path}.length: expected ${expected.length}, observed ${observed.length}`;
      for (let i = 0; i < expected.length; i++) {
        const difference = firstDifference(expected[i], observed[i], `${path}[${i}]`);
        if (difference) return difference;
      }
    } else if (expected && observed && typeof expected === 'object' && typeof observed === 'object') {
      for (const key of new Set([...Object.keys(expected), ...Object.keys(observed)])) {
        const difference = firstDifference((expected as Record<string, unknown>)[key], (observed as Record<string, unknown>)[key], `${path}.${key}`);
        if (difference) return difference;
      }
    }
    return `${path}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}`;
  };
  const failures: string[] = [];
  for (const row of rows) {
    try {
      const observed = await row.event();
      const difference = firstDifference(row.expect, observed);
      if (difference) failures.push(`${row.part}: ${difference}`);
    } catch (error) {
      failures.push(`${row.part}: expected event completion, observed exception ${String(error)}`);
    }
  }
  return failures;
}

export function evaluateRelayNatClassroom(r: RelayNatClassroomResult): SimWorldScenarioOutcome {
  const failures: string[] = [];
  if (r.peerFailLimit <= r.deviceFailLimit || r.peerFailLimit >= SEAT_COUNT * r.deviceFailLimit) {
    failures.push(`policy bounds device=${r.deviceFailLimit} peer=${r.peerFailLimit}`);
  }
  if (r.typoUnknownCodeOk !== r.typoAttempts) {
    failures.push(`typos unknown-code=${r.typoUnknownCodeOk}/${r.typoAttempts}`);
  }
  if (
    r.noisyDeviceUnknownOk !== r.deviceFailLimit ||
    r.noisyDeviceRefusalStatus !== 429 ||
    r.noisyDeviceRefusalCode !== 'rate-limited' ||
    !(r.noisyDeviceRetryMs && r.noisyDeviceRetryMs > 0)
  ) {
    failures.push(
      `noisy unknown=${r.noisyDeviceUnknownOk}/${r.deviceFailLimit} status=${r.noisyDeviceRefusalStatus} code=${r.noisyDeviceRefusalCode} retryMs=${r.noisyDeviceRetryMs}`,
    );
  }
  if (r.redeemOk !== SEAT_COUNT || r.redeemRefused !== 1) {
    failures.push(`redeem ok=${r.redeemOk} refused=${r.redeemRefused}`);
  }
  if (
    r.redeemRefusalStatus !== 409 ||
    r.redeemRefusalCode !== 'seats-full' ||
    r.redeemRefusalMessage !== REFUSAL_TEXT['seats-full']
  ) {
    failures.push(`41st status=${r.redeemRefusalStatus} code=${r.redeemRefusalCode} msg=${r.redeemRefusalMessage}`);
  }
  if (r.seatsByGrant.llm !== SEAT_COUNT || r.seatsByGrant.meshy !== SEAT_COUNT || r.seatsByGrant.higgsfield !== SEAT_COUNT) {
    failures.push(`seatsByGrant=${JSON.stringify(r.seatsByGrant)}`);
  }
  const expectedRotating = Math.max(0, r.peerFailLimit - (r.typoAttempts + r.deviceFailLimit + 1));
  if (
    r.rotatingUnknownOk !== expectedRotating ||
    r.rotatingRefusalStatus !== 429 ||
    r.rotatingRefusalCode !== 'rate-limited' ||
    !(r.rotatingRetryMs && r.rotatingRetryMs > 0)
  ) {
    failures.push(
      `rotating unknown=${r.rotatingUnknownOk}/${expectedRotating} status=${r.rotatingRefusalStatus} code=${r.rotatingRefusalCode} retryMs=${r.rotatingRetryMs}`,
    );
  }
  const expectedEarlyPeerFails = Math.max(0, r.peerFailLimit - r.deviceFailLimit);
  if (
    r.retryEarlyPeerFails !== expectedEarlyPeerFails ||
    r.retryLateDeviceFails !== r.deviceFailLimit ||
    r.retryBlockedStatus !== 429 ||
    r.retryBlockedCode !== 'rate-limited' ||
    !(r.retryGuidedMs && r.retryGuidedMs >= r.retryMinExpectedMs) ||
    r.retryAfterGuideStatus !== 200
  ) {
    failures.push(
      `guided-retry early=${r.retryEarlyPeerFails}/${expectedEarlyPeerFails} late=${r.retryLateDeviceFails}/${r.deviceFailLimit} first=${r.retryBlockedStatus}/${r.retryBlockedCode} retryMs=${r.retryGuidedMs}>=${r.retryMinExpectedMs} after=${r.retryAfterGuideStatus}`,
    );
  }
  if (
    r.overlayResolvedPeerLimit !== r.overlayExpectedPeerLimit ||
    !r.overlayWarnObserved ||
    r.overlayTyposUnknownOk !== r.overlayExpectedTypos ||
    r.overlayNextValidStatus !== 200 ||
    !r.overlayNextValidHasSeat
  ) {
    failures.push(
      `dual-overlay limit=${r.overlayResolvedPeerLimit}/${r.overlayExpectedPeerLimit} warn=${r.overlayWarnObserved} typos=${r.overlayTyposUnknownOk}/${r.overlayExpectedTypos} next=${r.overlayNextValidStatus}/${r.overlayNextValidCode ?? 'ok'} seat=${r.overlayNextValidHasSeat}`,
    );
  }
  const policyCases = [
    { part: 'C1.2 device policy override', event: [r.overlayDeviceUnknown, r.overlayDeviceBlockedStatus, r.overlayDeviceBlockedCode], expect: [2, 429, 'rate-limited'] },
    { part: 'C1.3 address policy override', event: [r.overlayPeerUnknown, r.overlayPeerBlockedStatus, r.overlayPeerBlockedCode], expect: [r.overlayExpectedPeerLimit, 429, 'rate-limited'] },
  ];
  for (const row of policyCases) {
    if (JSON.stringify(row.event) !== JSON.stringify(row.expect)) {
      failures.push(`${row.part}: expected ${JSON.stringify(row.expect)}, observed ${JSON.stringify(row.event)}`);
    }
  }
  if (r.rateLimitedAuditCount < 3) {
    failures.push(`rateLimitedAudit=${r.rateLimitedAuditCount}`);
  }
  if (!r.secretFree) failures.push('secret-leak');
  return failures.length === 0
    ? { ok: true }
    : { ok: false, reason: 'relay-nat-classroom', diff: failures.join(' · ') };
}

export const simWorldScenarios: SimWorldScenario[] = [
  {
    id: SCENE_ID,
    title: '40 classroom devices behind one NAT redeem one code while 12 neighbours mistype, one noisy device is refused alone, rotating ids hit the peer total cap, and retrying after guided retryMs passes',
    async run(ctx) {
      const r = await runRelayNatClassroom({ root: join(ctx.universeRoot, 'relay-nat-classroom'), random: ctx.random });
      ctx.recorder.event('grant.relay.natClassroom', { ...r });
      ctx.recorder.event(SIMKIT_METRIC_EVENT, {
        typoUnknownCodeOk: r.typoUnknownCodeOk,
        redeemOk: r.redeemOk,
        redeemRefused: r.redeemRefused,
        rotatingUnknownOk: r.rotatingUnknownOk,
        retryGuidedMs: r.retryGuidedMs,
        retryAfterGuideStatus: r.retryAfterGuideStatus,
        overlayResolvedPeerLimit: r.overlayResolvedPeerLimit,
        overlayNextValidStatus: r.overlayNextValidStatus,
        rateLimitedAuditCount: r.rateLimitedAuditCount,
      });
      const failures = await sealedClassroomCases(join(ctx.universeRoot, 'sealed-classroom-cases'));
      const legacy = evaluateRelayNatClassroom(r);
      if (!legacy.ok) failures.push(`existing scene checks: expected all checks pass, observed ${legacy.diff}`);
      return failures.length ? { ok: false, reason: 'relay-nat-classroom', diff: failures.join('\u2028') } : { ok: true };
    },
  },
];
