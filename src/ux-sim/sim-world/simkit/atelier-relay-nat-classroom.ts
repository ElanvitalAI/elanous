import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { debug } from '../../../debug/log.js';
import type { LogRecord } from '../../../mss/logging/record.js';
import { COMPUTE_GRANT_POLICY_PATH, parseGrantPolicy } from '../../../kit/compute-grant/policy.js';
import { resetLegacyPeerLimitWarningForTest, withRelayOverlay } from '../../../kit/compute-grant/relay-peer.js';
import { makeGrantRelay, REFUSAL_TEXT } from '../../../kit/compute-grant/relay.js';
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
      rateLimitedAuditCount,
      secretFree,
    };
  } finally {
    world?.store.close();
    if (ownedRoot) rmSync(root, { recursive: true, force: true });
  }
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
      return evaluateRelayNatClassroom(r);
    },
  },
];
