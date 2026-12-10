// LAND-LANE-ROOM-BY-CAPACITY ⊕ THROUGHPUT-FAST-MODE — literal expectations (hand-computed · independent of the product).
// 출처: R-TST36 장면 리터럴 — 합성 호스트 4 (16 cpu 저부하 · 8 cpu 고부하 · 미측정 · 정비 중) · 12-01 18:17 실측 cap 4 = 1 × 4.
import { describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
import { activeFast, closeFast, expireFast, fastLedgerPath, fastStatePath, fastWindowOf, openFast, parseFastPolicy, parseWindowMin, readFastState, startFast, type FastWindow } from './fast.js';
import { parseStageSlotsPolicy, planRemoteLane, planStageCap, stageSignals, stageSlotsTick, type LaneHost, type StageSlotsSnapshotLand, type StageSlotsSnapshotReview } from './index.js';
import { runResidentPulse, type PulseDeps } from '../../guardian-agent/pulse.js';
import { fileMemory } from '../../judge-butler/memory.js';
import { GUARDIAN_DEMOTERS, GUARDIAN_ID, GUARDIAN_SUPERVISOR } from '../../guardian-agent/body.js';
import type { HostProbe } from '../../guardian-agent/hosts.js';

const root = join(import.meta.dir, '../../..');
const slotsDoc = () => parse(readFileSync(join(root, 'graphs/policies/stage-slots.yaml'), 'utf8')) as unknown;
const targetsDoc = () => parse(readFileSync(join(root, 'graphs/policies/throughput-targets.yaml'), 'utf8')) as Record<string, unknown>;
const M = 60_000; // one minute in ms (test clock unit)
const T = Date.UTC(2026, 11, 1, 9, 30);
const AT_0 = new Date(T).toISOString();
const AT_120 = new Date(T + 120 * M).toISOString(); // the default window end (2 h)
const AT_480 = new Date(T + 480 * M).toISOString(); // the max window end (8 h)

// The four synthetic hosts (no real host names).
const HOSTS: LaneHost[] = [
  { host: 'host-big', ok: true, why: 'ok', capacity: null, active: 0, ncpu: 16, load1: 2 },     // 16 cpu, low load
  { host: 'host-busy', ok: true, why: 'ok', capacity: null, active: 0, ncpu: 8, load1: 7 },     // 8 cpu, high load
  { host: 'host-unmeasured', ok: true, why: 'ok', capacity: null, active: 0, ncpu: 12 },        // cores known, load stale
  { host: 'host-maint', ok: false, why: 'reserved (maintenance window)', capacity: null, active: 0, ncpu: 16, load1: 0 },
];
const policy = () => {
  const p = parseStageSlotsPolicy(slotsDoc());
  const land = p.stages.land!;
  return { ...p, stages: { ...p.stages, land: { ...land, remoteLane: { ...land.remoteLane!, headroom: 0.6 } } } }; // headroom = the guardian scale_headroom the live side fills
};
const FAST: FastWindow = { until: T + 120 * M, by: 'OP', headroom: 1, reviewPerReviewerSlots: 6, lossRateAbort: 0.6 };
const landRow = (min: number, waiting: number, cap: number, done = 1, losses = 0) => ({ at: new Date(T + min * M).toISOString(), stage: 'land', waiting, cap, done, refused: losses ? { 'unmerged-conflict': losses } : {} });

describe('lane room by capacity (합성 호스트 4)', () => {
  test('16 cpu low load = ⌊16 × 0.6 − 2⌋ = 7 · 8 cpu high load = 0 · unmeasured 12 cpu = ⌊12 × 0.25⌋ = 3 · maintenance = 0 → sum 10 > 4', () => {
    const lane = planRemoteLane({ hosts: HOSTS, need: Number.MAX_SAFE_INTEGER, prevOpen: [], policy: policy().stages.land!.remoteLane! });
    expect(lane.open).toEqual([{ host: 'host-big', room: 7 }, { host: 'host-unmeasured', room: 3 }]);
    expect(lane.roomAll).toBe(10);
    expect(lane.closed).toEqual([{ host: 'host-busy', why: 'host load 7/8 over the headroom' }, { host: 'host-maint', why: 'reserved (maintenance window)' }]);
  });
  test('the land cap follows the room: 30 waiting at cap 4 for one period → 10 (host-room)', () => {
    const t = stageSlotsTick({ now: T + 5 * M, policy: policy(), signalRows: [landRow(0, 30, 4), landRow(5, 30, 4)], prev: null, hosts: HOSTS, ghShareLeft: null });
    const land = t.snapshot.stages.land as StageSlotsSnapshotLand;
    expect([land.cap, land.blocked, land.lane.roomAll]).toEqual([10, 'host-room', 10]);
    expect(t.snapshot.fast).toBe(null);
  });
});

describe('FAST window', () => {
  test('policy: the live throughput-targets.yaml fast block', () => {
    expect(parseFastPolicy(targetsDoc())).toEqual({ laneHeadroomPolicy: 'host_load_per_cpu_max', reviewPerReviewerSlots: 10, lossRateAbort: 0.6, defaultWindowMin: 120, maxWindowMin: 480 }); // 출처: R-TST36 literal fixture (throughput-targets.yaml fast ⊕ stage-slots.yaml review)
    const bad = targetsDoc(); delete (bad.fast as Record<string, unknown>).loss_rate_abort;
    expect(() => parseFastPolicy(bad)).toThrow('throughput-targets policy: invalid fast.loss_rate_abort');
  });
  test('window: room at the overload line (16 − 2 = 14 · 8 − 7 = 1 · 3 · 0 = 18) · queue jump without a sustained period · maintenance stays 0', () => {
    const t = stageSlotsTick({ now: T + 5 * M, policy: policy(), signalRows: [landRow(5, 30, 4)], prev: null, hosts: HOSTS, ghShareLeft: null, fast: FAST });
    const land = t.snapshot.stages.land as StageSlotsSnapshotLand;
    expect([land.cap, land.blocked, land.lane.roomAll]).toEqual([18, 'host-room', 18]);
    expect(land.lane.closed).toEqual([{ host: 'host-maint', why: 'reserved (maintenance window)' }]);
    expect(land.lane.open.map(o => [o.host, o.room])).toEqual([['host-big', 14], ['host-unmeasured', 3], ['host-busy', 1]]);
    expect(t.snapshot.fast).toEqual({ until: AT_120, by: 'OP' });
    expect(t.snapshot.line.startsWith('FAST ~11:30Z(OP)')).toBe(true);
  });
  test('window over → the normal rules again (one row is not a sustained period → the cap holds at 4)', () => {
    const t = stageSlotsTick({ now: T + 121 * M, policy: policy(), signalRows: [landRow(121, 30, 4)], prev: null, hosts: HOSTS, ghShareLeft: null, fast: FAST });
    const land = t.snapshot.stages.land as StageSlotsSnapshotLand;
    expect([land.cap, land.lane.roomAll, t.snapshot.fast]).toEqual([4, 10, null]);
  });
  test('no shrink in the window at a 40 % loss · a 70 % surge still shrinks', () => {
    const p = policy().stages.land!;
    const at40 = stageSignals([landRow(5, 4, 10, 6, 4)], 'land');
    const at70 = stageSignals([landRow(5, 4, 10, 3, 7)], 'land');
    const normal = planStageCap({ now: T + 5 * M, stage: 'land', policy: p, signals: at40, current: 10, lastChangeAt: null, laneRoom: 18, ghShareLeft: null });
    const held = planStageCap({ now: T + 5 * M, stage: 'land', policy: p, signals: at40, current: 10, lastChangeAt: null, laneRoom: 18, ghShareLeft: null, fast: FAST });
    const surge = planStageCap({ now: T + 5 * M, stage: 'land', policy: p, signals: at70, current: 10, lastChangeAt: null, laneRoom: 18, ghShareLeft: null, fast: FAST });
    expect([normal.cap, held.cap, surge.cap]).toEqual([6, 10, 3]);
  });
  test('the GitHub budget still blocks the jump in the window', () => {
    const p = policy().stages.land!;
    const r = planStageCap({ now: T + 5 * M, stage: 'land', policy: p, signals: stageSignals([landRow(5, 30, 4)], 'land'), current: 4, lastChangeAt: null, laneRoom: 18, ghShareLeft: 0.1, fast: FAST });
    expect([r.cap, r.blocked]).toEqual([4, 'gh-budget']);
  });
  test('review in the window: 2 halves × 6 = 12 (ceiling 8 lifted) · after the window 8', () => {
    const rv = (min: number) => ({ at: new Date(T + min * M).toISOString(), stage: 'review', waiting: 20, inflight: 8, cap: 8, done: 1, refused: {} }); // 출처: R-TST36 literal fixture (throughput-targets.yaml fast ⊕ stage-slots.yaml review)
    const prev = { at: new Date(T).toISOString(), stages: { review: { cap: 8, changedAt: new Date(T - 60 * M).toISOString(), lastGoodCap: 8 } } }; // 출처: R-TST36 literal fixture (throughput-targets.yaml fast ⊕ stage-slots.yaml review)
    const inWin = stageSlotsTick({ now: T + 10 * M, policy: policy(), signalRows: [rv(0), rv(5), rv(10)], prev, hosts: [], ghShareLeft: null, review: { unblocked: ['half-a', 'half-b'] }, fast: FAST });
    const after = stageSlotsTick({ now: T + 130 * M, policy: policy(), signalRows: [rv(120), rv(125), rv(130)], prev, hosts: [], ghShareLeft: null, review: { unblocked: ['half-a', 'half-b'] }, fast: FAST });
    expect([(inWin.snapshot.stages.review as StageSlotsSnapshotReview).cap, (inWin.snapshot.stages.review as StageSlotsSnapshotReview).room]).toEqual([12, 12]);
    expect([(after.snapshot.stages.review as StageSlotsSnapshotReview).cap, (after.snapshot.stages.review as StageSlotsSnapshotReview).room]).toEqual([8, 8]);
  });
  test('open / clamp / status / stop / expire — one ledger row each', () => {
    const p = parseFastPolicy(targetsDoc());
    expect([parseWindowMin('90m'), parseWindowMin('2h'), parseWindowMin('1h30m'), parseWindowMin('0m'), parseWindowMin('soon')]).toEqual([90, 120, 90, null, null]);
    const dir = mkdtempSync(join(tmpdir(), 'fast-'));
    const now = new Date(T);
    const long = openFast({ policy: p, now, forMin: 600, by: 'OP', why: 'drain' });
    expect([long.windowMin, long.until, long.clamped]).toEqual([480, AT_480, true]);
    const s = openFast({ policy: p, now, forMin: null, by: 'OP', why: 'drain' });
    startFast(dir, s, p);
    expect(activeFast(readFastState(dir), T + 119 * M)?.until).toBe(AT_120);
    expect(fastWindowOf(readFastState(dir), p, 1, T + 10 * M)).toEqual({ until: T + 120 * M, by: 'OP', headroom: 1, reviewPerReviewerSlots: 10, lossRateAbort: 0.6 });
    expect(expireFast(dir, new Date(T + 60 * M))).toBe(null);
    expect(expireFast(dir, new Date(T + 120 * M))).toBe('FAST 창 끝 — 보통 규칙으로 복귀');
    expect(existsSync(fastStatePath(dir))).toBe(false);
    startFast(dir, openFast({ policy: p, now, forMin: 30, by: 'CEO', why: '' }), p);
    expect(closeFast(dir, 'stop', 'OP', new Date(T + 5 * M))).toBe(true);
    expect(closeFast(dir, 'stop', 'OP', new Date(T + 6 * M))).toBe(false);
    const rows = readFileSync(fastLedgerPath(dir), 'utf8').trim().split('\n').map(l => JSON.parse(l) as Record<string, unknown>);
    expect(rows.map(r => [r.action, r.by])).toEqual([['start', 'OP'], ['expired', 'GUARDIAN'], ['start', 'CEO'], ['stop', 'OP']]);
    expect(rows[0]).toEqual({ at: AT_0, action: 'start', by: 'OP', until: AT_120, windowMin: 120, why: 'drain', how: { laneHeadroomPolicy: 'host_load_per_cpu_max', reviewPerReviewerSlots: 10, lossRateAbort: 0.6 } });
    writeFileSync(fastStatePath(dir), 'not json');
    expect(expireFast(dir, new Date(T))).toBe('FAST 창 끝 — 보통 규칙으로 복귀'); // a torn window file closes too
  });
});

describe('the guardian pulse writes its probes as host facts (the lane room source)', () => {
  test('one pulse → the hostFacts port gets the same probes the world aggregate uses', () => {
    const dir = mkdtempSync(join(tmpdir(), 'pulse-facts-'));
    const memory = fileMemory(dir, { agent: GUARDIAN_ID, supervisor: GUARDIAN_SUPERVISOR, demoters: GUARDIAN_DEMOTERS });
    const probes: HostProbe[] = [{ host: 'host-big', reachable: true, load1: 2, ncpu: 16 }, { host: 'host-down', reachable: false, load1: null, ncpu: null, why: 'ssh timeout' }];
    const written: HostProbe[][] = [];
    memory.setLevel('shadow', 'OP', 'test');
    const deps: PulseDeps = { stateRoot: dir, now: new Date(T), memory, probes: () => probes, hostFacts: (p) => { written.push([...p]); return p.length; },
      fuelSnapshot: () => null, credentials: () => [], scanSecrets: () => [], refreshFuel: () => {}, supervisors: () => [], post: () => null,
      heavy: () => { throw new Error('not in this test'); }, beat: () => {} };
    runResidentPulse(deps);
    expect(written).toEqual([probes]);
  });
});

test('stage snapshot exposes queue and signal age for spot supply', () => {
  const t = stageSlotsTick({ now: T + 5 * M, policy: policy(), signalRows: [landRow(0, 30, 4), landRow(5, 30, 4)], prev: null, hosts: HOSTS, ghShareLeft: null });
  expect(t.snapshot.stages.land).toMatchObject({ queueDepth: 30, signalAgeMin: 0 });
});
