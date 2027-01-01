// GATE-DESK kit — the shipped kinds parse, a malformed pack throws, the launchKey depends only on the dedupe params, and the
// e4 room is narrowed to the world host registry (the evidence door's test hosts).
import { afterEach, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { cancelStaleHeadJobs, collect, deskRepeatDiagnosis, dispatchOnce, fileDeskStore, finish, infraHostObservation, isInfraOutcome, launchKey, launchZeroIncidents, nextLaunchZero, parseJobKinds, requeueBusy, submit } from './index.js';
import { recordTestStageSignal, runPregateLightJob, commitsToSend, runPrFactsJob } from './live.js';
import { readStageSignals, stageSignalsPath } from '../stage-slots/live.js';
import { findSameHeadPregateReceipt, readPregateReceipt } from '../receipt/index.js';
import { planTick, runTick, type ButlerPorts, type ButlerView, type DeskPort } from '../../judge-butler/body.js';
import type { CellIn, PrFacts } from '../../judge-butler/done-when.js';
import { makeInputFp, prFactsJobParams } from '../pr-facts/envelope.js';
import { PR_FACTS_BEGIN, PR_FACTS_END } from '../pr-facts/worker.js';
import { fileMemory } from '../../judge-butler/memory.js';
import { simWorldScenarios } from '../../ux-sim/sim-world/land/ready-head-always-has-a-check-rest-c2.js';
import { runSimWorlds } from '../../ux-sim/sim-world/kernel.js';

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const kinds = parseJobKinds(readFileSync(resolve(import.meta.dir, '../../../graphs/policies/job-kinds.yaml'), 'utf8'));

test('shipped kinds: pr-repair, review-repair, pregate-light, cheap-check, pr-facts, land-facts, e4-evidence, sim-scene, land-run, land-finisher, risk-dryrun, offload-run with their dedupe fields', () => {
  expect([...kinds.kinds.keys()]).toEqual(['pr-repair', 'review-repair', 'pregate-light', 'receipt-probe', 'cheap-check', 'wide-check', 'main-suite', 'main-hourly', 'pr-facts', 'land-facts', 'e4-evidence', 'sim-scene', 'land-run', 'land-finisher', 'risk-dryrun', 'offload-run']);
  expect([...kinds.kinds.values()].map((k) => `${k.id}:${k.wired}:${k.room}`)).toEqual(['pr-repair:true:lane', 'review-repair:true:lane', 'pregate-light:true:lane', 'receipt-probe:true:lane', 'cheap-check:true:lane', 'wide-check:true:lane', 'main-suite:true:lane', 'main-hourly:true:lane', 'pr-facts:true:lane', 'land-facts:true:lane', 'e4-evidence:true:lane', 'sim-scene:true:lane', 'land-run:true:requester', 'land-finisher:true:requester', 'risk-dryrun:true:requester', 'offload-run:true:lane']);
  expect(kinds.kinds.get('wide-check')!.dedupe).toEqual(['pr', 'head']);
  expect(kinds.kinds.get('review-repair')!.dedupe).toEqual(['pr', 'head']);
  expect(kinds.kinds.get('pr-repair')!.dedupe).toEqual(['pr', 'head']);
  expect(kinds.kinds.get('land-facts')!.dedupe).toEqual(['pr', 'head', 'fp']);
  expect(kinds.kinds.get('land-facts')!.lane).toBe('test-run');
  expect(kinds.kinds.get('land-facts')!.hostRegistry).toBe(true);
  expect(kinds.kinds.get('land-facts')!.infraRequeue).toBe(true);
  expect(kinds.kinds.get('offload-run')!.dedupe).toEqual(['snapshot', 'cmd', 'cwd', 'nonce']);
  expect(kinds.kinds.get('offload-run')!.lane).toBe('test-run');
  expect(kinds.kinds.get('land-finisher')!.dedupe).toEqual(['batch']);
  expect(kinds.kinds.get('land-run')!.dedupe).toEqual(['pr', 'head', 'n', 'retry']);
  expect(kinds.kinds.get('cheap-check')!.dedupe).toEqual(['pr', 'head', 'main']);
  expect(kinds.kinds.get('main-suite')!.dedupe).toEqual(['night', 'piece']);
  expect(kinds.kinds.get('main-suite')!.priority).toBe(5);
  expect(kinds.kinds.get('pregate-light')!.dedupe).toEqual(['pr', 'head', 'main?']);
  expect(kinds.kinds.get('pregate-light')!.lane).toBe('pregate');
  expect(kinds.kinds.get('pregate-light')!.hostRegistry).toBe(true);
  expect(kinds.kinds.get('e4-evidence')!.dedupe).toEqual(['cell', 'build']);
  expect(kinds.kinds.get('e4-evidence')!.hostRegistry).toBe(true);
  expect(kinds.kinds.get('sim-scene')!.hostRegistry).toBe(false);
});

test('an undeclared kind refuses submit', () => {
  const dir = mkdtempSync(join(tmpdir(), 'gate-desk-kit-')); dirs.push(dir);
  expect(() => submit(fileDeskStore(dir, () => 0), kinds, { kind: 'phase-dryrun', by: 'COS', params: { plan: 'p1', build: 'abc' } }, 0)).toThrow('not declared');
});

test('a malformed pack throws (no silent default)', () => {
  expect(() => parseJobKinds('version: 2\nkinds: {}\n')).toThrow('version 1');
  expect(() => parseJobKinds('version: 1\nkinds:\n  x: { dedupe: [], lane: tsc }\n')).toThrow('x.dedupe');
});

test('launchKey: only the dedupe params count · a missing one throws', () => {
  const k = kinds.kinds.get('e4-evidence')!;
  const a = launchKey(k, { cell: 'C-1', build: 'abc', version: '0.4.3' });
  expect(a).toBe(launchKey(k, { cell: 'C-1', build: 'abc', version: '0.4.4' }));
  expect(a).not.toBe(launchKey(k, { cell: 'C-1', build: 'abd', version: '0.4.3' }));
  expect(a.startsWith('e4-evidence-')).toBe(true);
  expect(() => launchKey(k, { cell: 'C-1' })).toThrow('param build is required');
});

test('e4-evidence requires a registry host; sim-scene may use any capable room host', () => {
  const dir = mkdtempSync(join(tmpdir(), 'gate-desk-kit-')); dirs.push(dir);
  const store = fileDeskStore(dir, () => 0);
  submit(store, kinds, { kind: 'e4-evidence', by: 'JUDGE-BUTLER', params: { cell: 'C-1', build: 'abc', version: '0.4.3' } }, 0);
  // A registered scene: the desk places none whose world it cannot read, for it cannot know the tools it needs.
  submit(store, kinds, { kind: 'sim-scene', by: 'JUDGE-BUTLER', params: { world: 'judge', scene: 'JUDGE-ROUND-ENDS-ITSELF', pr: '1', head: 'h' } }, 0);
  const r = dispatchOnce(store, kinds, { nowMs: 1, runnerHost: 'hq', alive: () => true, kill: () => {}, launch: () => 7,
    room: () => [{ host: 'vm1', free: 1, tags: ['capability:userns'] }, { host: 'vm3', free: 1, tags: ['capability:userns'] }], registryHosts: () => new Set(['vm3']) });
  expect(r.launched.map((l) => `${l.kind}@${l.host}`).sort()).toEqual(['e4-evidence@vm3', 'sim-scene@vm1']);
});

test('GATE-DESK-DISPATCH-ZERO: one host shared by two lanes is spent once — pregate ⊕ pr-facts never oversubscribe its slots in one pass', () => {
  const dir = mkdtempSync(join(tmpdir(), 'gate-desk-kit-')); dirs.push(dir);
  const store = fileDeskStore(dir, () => 0);
  for (let pr = 1; pr <= 3; pr++) submit(store, kinds, { kind: 'pregate-light', by: 'OP', params: { pr: String(pr), head: 'a'.repeat(40) } }, 0);
  for (let pr = 11; pr <= 13; pr++) submit(store, kinds, { kind: 'pr-facts', by: 'JUDGE-BUTLER', params: { pr: String(pr), head: 'b'.repeat(40), old: 'none', policy: 'p' } }, 0);
  // the 12-09 shape: each lane's room lists the same 2-slot spot host
  const r = dispatchOnce(store, kinds, { nowMs: 1, runnerHost: 'hq', alive: () => true, kill: () => {}, launch: () => 7,
    room: () => [{ host: 'spot1', free: 2 }], registryHosts: () => new Set(['spot1']) });
  expect(r.launched).toHaveLength(2);
  expect(r.launched.map((l) => l.kind).sort()).toEqual(['pr-facts', 'pregate-light']); // min_share 1 each · 2 slots, never 4 (rc 98 busy bounce)
});

test('REPAIR-GOAL-NEEDS-NO-CHECK-SEAT: waiting repair goals take no check seat, and go out while every check seat is taken', () => {
  const dir = mkdtempSync(join(tmpdir(), 'gate-desk-kit-')); dirs.push(dir);
  const store = fileDeskStore(dir, () => 0), seats = 3;
  for (let pr = 1; pr <= seats + 1; pr++) submit(store, kinds, { kind: 'pregate-light', by: 'STEWARD', params: { pr: String(pr), head: 'a'.repeat(40) } }, 0);
  for (let pr = 11; pr <= 12; pr++) submit(store, kinds, { kind: 'pr-repair', by: 'PR-LEAD', params: { pr: String(pr), head: 'b'.repeat(40), branch: 'fleet/x' } }, 0);
  const r = dispatchOnce(store, kinds, { nowMs: 1, runnerHost: 'hq', alive: () => true, kill: () => {}, launch: () => 7,
    room: lane => lane === 'pregate' ? [{ host: 'check1', free: seats }] : [{ host: 'vm1', free: seats }], registryHosts: () => new Set(['check1', 'vm1']) });
  const of = (kind: string) => r.launched.filter(l => l.kind === kind).map(l => l.host);
  expect(of('pregate-light')).toEqual(Array.from({ length: seats }, () => 'check1'));
  expect(of('pr-repair')).toEqual(['vm1', 'vm1']);
});

test('GATE-DESK-LAUNCH-ZERO: an empty host registry with room 9 launches nothing → stalled lanes with the reason (12-03 HQ)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'gate-desk-kit-')); dirs.push(dir);
  const store = fileDeskStore(dir, () => 0);
  submit(store, kinds, { kind: 'pregate-light', by: 'TC', params: { pr: '1', head: 'a'.repeat(40) } }, 0);
  submit(store, kinds, { kind: 'e4-evidence', by: 'JUDGE-BUTLER', params: { cell: 'C-1', build: 'abc', version: '0.4.3' } }, 0);
  const deps = { nowMs: 1, runnerHost: 'hq', alive: () => true, kill: () => {}, launch: () => 7, room: () => [{ host: 'mbp', free: 2, tags: ['capability:userns'] }, { host: 'aws2', free: 5, tags: ['capability:userns'] }] };
  const r = dispatchOnce(store, kinds, { ...deps, registryHosts: () => new Set<string>() });
  expect(r.launched).toEqual([]);
  expect(r.room).toEqual({ pregate: 7, 'test-run': 7 });
  expect(Object.keys(r.stalled ?? {}).sort()).toEqual(['pregate', 'test-run']);
  expect(r.stalled!.pregate!.why.startsWith('registry-empty: lane pregate')).toBe(true);
  expect(r.stalled!.pregate!.queued).toBe(1);
  // room hosts the registry does not know → registry-miss (host names listed)
  const miss = dispatchOnce(store, kinds, { ...deps, registryHosts: () => new Set(['msb1', 'minim5']) });
  expect(miss.stalled!['test-run']!.why).toBe('registry-miss: lane test-run — room hosts aws2,mbp have no eligible entry in the world host registry');
  // a known host → it launches and no stall is reported
  const ok = dispatchOnce(store, kinds, { ...deps, registryHosts: () => new Set(['aws2']) });
  expect(ok.launched.map((l) => `${l.kind}@${l.host}`).sort()).toEqual(['e4-evidence@aws2', 'pregate-light@aws2']);
  expect(ok.stalled).toBeUndefined();
});

test('GATE-DESK-LAUNCH-ZERO: held jobs and zero room are not stalls; the lane cap reads as lane-cap', () => {
  const dir = mkdtempSync(join(tmpdir(), 'gate-desk-kit-')); dirs.push(dir);
  const store = fileDeskStore(dir, () => 0);
  submit(store, kinds, { kind: 'pregate-light', by: 'TC', params: { pr: '1', head: 'a'.repeat(40) } }, 0);
  const deps = { nowMs: 1, runnerHost: 'hq', alive: () => true, kill: () => {}, launch: () => 7, registryHosts: () => new Set(['vm1']) };
  expect(dispatchOnce(store, kinds, { ...deps, room: () => [{ host: 'vm1', free: 2 }], held: () => 'recovery' }).stalled).toBeUndefined();
  expect(dispatchOnce(store, kinds, { ...deps, room: () => [] }).stalled).toBeUndefined();
  const capped = dispatchOnce(store, kinds, { ...deps, room: () => [{ host: 'vm1', free: 2 }], laneCap: () => 0 });
  expect(capped.room.pregate).toBe(0); // cap 0 → no room → not a stall (the room itself says why)
  expect(capped.stalled).toBeUndefined();
});

test('GATE-DESK-LAUNCH-ZERO: the streak counts passes per lane, resets on a launch or a new cause, and N passes = one incident card', () => {
  expect(kinds.desk.launchZeroTicksMax).toBe(3);
  expect(parseJobKinds('version: 1\nkinds: {}\ndesk: { overrun_multiplier: 1.5, lost_grace_min: 2, keep_done_min: 1, submit_per_tick_max: 1 }\n').desk.launchZeroTicksMax).toBeNull();
  const stall = { pregate: { queued: 37, room: 9, why: 'registry-empty: lane pregate — x' } };
  let st = nextLaunchZero({}, { at: '2026-12-03T11:00:00Z', stalled: stall });
  st = nextLaunchZero(st, { at: '2026-12-03T11:02:00Z', stalled: stall });
  expect(launchZeroIncidents(st, 3)).toEqual([]);
  st = nextLaunchZero(st, { at: '2026-12-03T11:04:00Z', stalled: stall });
  const inc = launchZeroIncidents(st, 3);
  expect(inc).toEqual([{ why: 'launch-zero registry-empty: lane pregate — x', count: 3, kinds: ['pregate'], lastAt: '2026-12-03T11:04:00Z' }]);
  expect(st.pregate!.since).toBe('2026-12-03T11:00:00Z');
  expect(deskRepeatDiagnosis(inc[0]!).cls).toBe('desk-launch-zero');
  expect(launchZeroIncidents(st, null)).toEqual([]);
  // a new cause restarts the count · a pass with no stall drops the lane
  expect(nextLaunchZero(st, { at: 't', stalled: { pregate: { queued: 1, room: 1, why: 'slots: lane pregate — y' } } }).pregate!.ticks).toBe(1);
  expect(nextLaunchZero(st, { at: 't' })).toEqual({});
});

test('2b capacity: the shipped hysteresis numbers (GATE-INTAKE §6) and a missing block throws', () => {
  const { parseCapacityPolicy } = require('./capacity.js') as typeof import('./capacity.js');
  const p = parseCapacityPolicy(readFileSync(resolve(import.meta.dir, '../../../graphs/policies/job-kinds.yaml'), 'utf8'));
  expect([p.scaleUpAfterMin, p.scaleDownIdleMin, p.minLeaseMin, p.cooldownMin, p.stepMaxSlots]).toEqual([3, 30, 30, 10, 4]);
  expect(p.flap).toEqual({ failsMax: 2, windowMin: 60, cooldownMin: 30 });
  expect(() => parseCapacityPolicy('version: 1\nkinds: {}\n')).toThrow('capacity: block required');
});

test('2b capacity: a request no one answers expires; an unsigned plan refuses (room only)', () => {
  const { decideCapacity, parseCapacityPolicy } = require('./capacity.js') as typeof import('./capacity.js');
  const p = parseCapacityPolicy(readFileSync(resolve(import.meta.dir, '../../../graphs/policies/job-kinds.yaml'), 'utf8'));
  const reason = { queued: 9, oldestAgeMin: 4, estMin: 5, targetMin: 15, running: 0, room: 0, needSlots: 3 };
  const req = (id: string, at: string, exp: string) => ({ v: 1 as const, id, type: 'request' as const, at, by: 'GATE-DESK', why: 'w', kind: 'scale-up' as const, lane: 'test-run', slots: 3, reason, ttlMin: 10, expiresAt: exp });
  const ports = { requestLease: () => { throw new Error('must not lease'); }, releaseLease: () => {}, card: () => 'c' };
  const d = decideCapacity({ rows: [req('r1', '2026-12-01T22:00:00.000Z', '2026-12-01T22:10:00.000Z'), req('r2', '2026-12-01T22:11:00.000Z', '2026-12-01T22:21:00.000Z')], policy: p,
    nowMs: Date.UTC(2026, 11, 1, 22, 12), candidates: [{ host: 'vm3', lanes: ['test-run'], ratePerHourUsd: 1 }], leases: [], failures: [], spend: { estKrw: 0, capKrw: 3000000, usdKrw: 1400 }, planCapSlots: null }, ports);
  expect(d.responses.map((r) => `${r.requestId} ${r.decision}`)).toEqual(['r1 expired', 'r2 refused']);
  expect(d.responses[1]!.why).toContain('서명된 자원 계획 없음');
});

test('a requester-room kind (land-run) launches on the runner host with no lane room · a lane kind still waits for room', () => {
  const dir = mkdtempSync(join(tmpdir(), 'gate-desk-kit-')); dirs.push(dir);
  const store = fileDeskStore(dir, () => 0);
  submit(store, kinds, { kind: 'land-run', by: 'land-graph', params: { pr: '7', head: 'abc', n: '1', retry: '0' } }, 0);
  submit(store, kinds, { kind: 'sim-scene', by: 'judge-butler', params: { world: 'w', scene: 's', pr: '7', head: 'abc' } }, 0);
  const r = dispatchOnce(store, kinds, { nowMs: 0, runnerHost: 'hq0', alive: () => true, kill: () => {}, room: () => [], launch: () => 4242 });
  expect(r.launched.map((l) => `${l.kind}@${l.host}`)).toEqual(['land-run@hq0']);
  expect(r.queued).toEqual({ 'sim-scene': { count: 1, oldestMin: 0 } });
  expect(() => parseJobKinds('version: 1\nkinds:\n  x: { dedupe: [a], lane: l, slots: 1, timeout_min: 1, priority: 1, min_share: 1, retry_after_min: 0, max_attempts: 1, room: far }\ndesk: { lost_grace_min: 1, keep_done_min: 1, submit_per_tick_max: 1 }\n')).toThrow('x.room');
});

test('GATE-DESK-PREGATE-LIGHT-KIND: merged PR head dispatches on pregate lane and writes canonical PREGATE-GREEN/RED receipt', () => {
  const dir = mkdtempSync(join(tmpdir(), 'gate-desk-pregate-')); dirs.push(dir);
  const stateRoot = join(dir, 'state');
  const seatState = join(dir, 'seat-state');
  const store = fileDeskStore(join(stateRoot, 'gate-desk'), () => 1_700_000_000_000);
  const head = 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678';
  const sub = submit(store, kinds, { kind: 'pregate-light', by: 'JUDGE-BUTLER', params: { pr: '41190', head, cell: 'LAND100', merged: 'true' } }, 1_700_000_000_000);
  expect(sub.reused).toBe(false);
  expect(sub.job.key.startsWith('pregate-light-')).toBe(true);
  // Dedupe: same (pr, head) reuses the open job even with different extra metadata
  const dup = submit(store, kinds, { kind: 'pregate-light', by: 'JUDGE-BUTLER', params: { pr: '41190', head, cell: 'OTHER' } }, 1_700_000_001_000);
  expect(dup.reused).toBe(true);
  expect(dup.job.key).toBe(sub.job.key);

  const disp = dispatchOnce(store, kinds, {
    nowMs: 1_700_000_002_000,
    runnerHost: 'hq0',
    alive: () => true,
    kill: () => {},
    launch: () => 4242,
    room: (lane) => (lane === 'pregate' ? [{ host: 'vm1', free: 2 }, { host: 'vm2', free: 1 }] : []),
    registryHosts: () => new Set(['vm2']),
  });
  expect(disp.launched).toEqual([{ key: sub.job.key, kind: 'pregate-light', host: 'vm2' }]);
  const running = store.read(sub.job.key)!;

  // Busy host requeues cleanly
  const busyOut = runPregateLightJob(running, {
    stateRoot, seatState, timeoutMs: 60_000,
    ensureCommit: () => ({ ok: true }),
    runRemote: () => ({ kind: 'busy', occupied: 4 }),
  });
  expect('busy' in busyOut).toBe(true);
  requeueBusy(store, running.key, running.attempt, (busyOut as { busy: string }).busy, 1_700_000_003_000);
  expect(store.read(running.key)!.status).toBe('queued');

  // Re-dispatch and complete GREEN for merged head
  dispatchOnce(store, kinds, {
    nowMs: 1_700_000_004_000, runnerHost: 'hq0', alive: () => true, kill: () => {}, launch: () => 4243,
    room: (lane) => (lane === 'pregate' ? [{ host: 'vm2', free: 1 }] : []),
    registryHosts: () => new Set(['vm2']),
  });
  const running2 = store.read(sub.job.key)!;
  const focusedRaw = ' 5 pass\n 0 fail\n';
  const greenOut = runPregateLightJob(running2, {
    stateRoot, seatState, timeoutMs: 60_000, now: () => 1_700_000_064_000,
    ensureCommit: () => ({ ok: true }),
    runRemote: (h) => ({
      kind: 'done',
      rc: 0,
      stderr: '',
      stdout: [
        '__GATE_DESK_PREGATE_BEGIN__',
        JSON.stringify({
          head: h,
          grade: 'L2',
          focused: ['src/kit/gate-desk/gate-desk.test.ts'],
          steps: [{ name: 'diff-check', exit: 0 }, { name: 'focused', exit: 0 }, { name: 'changed-tsc', exit: 0 }],
          focusedRaw,
          changedTscRaw: '[tsc-gate] PASS — full repository and PWA clean\n',
          failure: null,
        }),
        '__GATE_DESK_PREGATE_END__',
      ].join('\n'),
    }),
  });
  expect('busy' in greenOut).toBe(false);
  if ('busy' in greenOut) throw new Error('unexpected busy');
  expect(greenOut.rc).toBe(0);
  expect(greenOut.failed).toBeUndefined();
  const receipt = findSameHeadPregateReceipt(seatState, 41190, head);
  expect(receipt).not.toBeNull();
  expect(receipt!.head).toBe(head);
  expect(receipt!.host).toBe('vm2');
  expect(receipt!.status).toBe('LIGHT_PASS_NOT_FULL_GATE');
  expect(receipt!.focusedExit).toBe(0);
  expect(receipt!.tscExit).toBe(0);
  expect(JSON.parse(readFileSync(join(receipt!.dir, 'receipt.json'), 'utf8')).security).toEqual({
    status: 'REVIEW_REQUIRED', candidates: [], scanned: false,
  });
  expect(receipt!.dir.endsWith(`PREGATE-GREEN/41190-${head.slice(0, 12)}-vm2`)).toBe(true);
  expect(existsSync(join(receipt!.dir, 'SUMMARY.json'))).toBe(true);
  expect(readFileSync(join(receipt!.dir, 'focused.raw'), 'utf8')).toBe(focusedRaw);
  expect(readFileSync(join(receipt!.dir, 'changed-tsc.raw'), 'utf8')).toBe('[tsc-gate] PASS — full repository and PWA clean\n');
  expect(JSON.parse(readFileSync(join(receipt!.dir, 'receipt.json'), 'utf8')).rawSha256['changed-tsc.raw']).toMatch(/^[0-9a-f]{64}$/u);

  // Failing focused step writes canonical PREGATE-RED receipt and finishes with rc 1
  const headRed = 'b2c3d4e5f60718293a4b5c6d7e8f901234567890';
  const subRed = submit(store, kinds, { kind: 'pregate-light', by: 'JUDGE-BUTLER', params: { pr: '41191', head: headRed, cell: 'RED-CELL' } }, 1_700_000_070_000);
  dispatchOnce(store, kinds, {
    nowMs: 1_700_000_071_000, runnerHost: 'hq0', alive: () => true, kill: () => {}, launch: () => 4244,
    room: (lane) => (lane === 'pregate' ? [{ host: 'vm2', free: 2 }] : []),
    registryHosts: () => new Set(['vm2']),
  });
  const redOut = runPregateLightJob(store.read(subRed.job.key)!, {
    stateRoot, seatState, timeoutMs: 60_000, now: () => 1_700_000_090_000,
    ensureCommit: () => ({ ok: true }),
    runRemote: (h) => ({
      kind: 'done',
      rc: 1,
      stderr: '',
      stdout: [
        '__GATE_DESK_PREGATE_BEGIN__',
        JSON.stringify({
          head: h,
          grade: 'L2',
          focused: ['src/foo.test.ts'],
          steps: [{ name: 'diff-check', exit: 0 }, { name: 'focused', exit: 1 }, { name: 'changed-tsc', exit: 0 }],
          focusedRaw: ' 1 pass\n 1 fail\n',
          changedTscRaw: '[tsc-gate] error TS2741: required field missing\n',
          failure: 'focused',
        }),
        '__GATE_DESK_PREGATE_END__',
      ].join('\n'),
    }),
  });
  expect('busy' in redOut).toBe(false);
  if ('busy' in redOut) throw new Error('unexpected busy');
  expect(redOut.rc).toBe(1);
  const redDir = join(seatState, 'RES', 'evidence', 'PREGATE-RED', `41191-${headRed.slice(0, 12)}-vm2`);
  const redReceipt = readPregateReceipt(redDir, { red: true, expectedPr: 41191 });
  expect(redReceipt).not.toBeNull();
  expect(redReceipt!.red?.failure).toBe('focused');
  expect(redReceipt!.red?.failed).toEqual([{ name: 'focused', exit: 1 }]);
  expect(readFileSync(join(redDir, 'changed-tsc.raw'), 'utf8')).toBe('[tsc-gate] error TS2741: required field missing\n');
});

test('GATE-DESK-PREGATE-LIGHT-KIND: judge-butler auto-submits pregate-light on missing same-head receipt and signs green once receipt lands', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'gate-desk-butler-pregate-')); dirs.push(dir);
  const stateRoot = join(dir, 'state');
  const seatState = join(dir, 'seat-state');
  const nowMs = Date.UTC(2026, 11, 2, 1, 0);
  const store = fileDeskStore(join(stateRoot, 'gate-desk'), () => nowMs);
  const head = 'd4e5f60718293a4b5c6d7e8f901234567890abcd';
  const cell: CellIn & { status: string; evidence: string } = {
    id: 'PG-AUTO-1',
    title: 'PG-AUTO-1\n- 완료 경계 증거 명령: bun test src/pg-auto.test.ts',
    doneCriterion: 'Merged change with passing receipt',
    status: 'yellow',
    owner: 'TC-H-1',
    evidence: '#41901 merged',
    updatedAt: '2026-12-02T00:00:00.000Z',
    updatedBy: 'TC',
  };
  const prFacts = new Map<number, PrFacts>([[
    41901,
    {
      pr: 41901,
      merged: true,
      landedHead: head,
      receipt: null,
      files: ['src/pg-auto.ts'],
      securityFindings: [],
      binding: { declared: ['PG-AUTO-1'], title: [], branch: [], pipeline: [], selfDeclared: true, evidence: [] },
    },
  ]]);
  const mem = fileMemory(join(dir, 'butler-mem'));
  const desk: DeskPort = {
    submit: (kind, params) => {
      const r = submit(store, kinds, { kind, by: 'JUDGE-BUTLER', params }, nowMs);
      return { key: r.job.key, status: r.job.status, reused: r.reused, requeued: r.requeued, attempt: r.job.attempt };
    },
    collect: () => collect(store, 'JUDGE-BUTLER'),
  };
  const makeView = (t: number): ButlerView => ({
    now: new Date(t),
    version: '0.4.3',
    build: 'e'.repeat(40),
    cells: [{ ...cell }],
    prFacts: new Map(prFacts),
    holds: [],
    blocks: [],
    hands: [],
  });
  const ports: ButlerPorts = {
    memory: mem,
    merged: new Set([41901]),
    sign: (_id, evidence, _expected, a) => { Object.assign(cell, { status: 'green', evidence, updatedBy: a.decidedBy }); },
    readCell: (id) => (id === cell.id ? { ...cell } : null),
    freshFacts: () => new Map(prFacts),
    decomposeCriterion: async (_id, text) => ({ trusted: true, requirements: [{ id: 'R1', text, classification: 'must' }] }),
    judgeCriterion: async (input) => ({ trusted: true, policyVersion: 'sim', requirements: input.requirements.map((req) => ({ id: req.id, classification: 'must', fulfilled: true, evidenceIds: [input.evidence[0]!.id], reason: 'ok' })) }),
    expireHolds: () => [],
    post: () => null,
    answerHand: () => null,
    escalateHand: () => null,
    desk,
  } as ButlerPorts;

  // Tick 1: missing same-head receipt → planTick emits pregate-light and runTick submits it to GATE-DESK
  const p1 = planTick(makeView(nowMs), mem.readState(), null, { desk: true });
  expect(p1.actions.some((a) => a.kind === 'pregate-light' && a.cell === 'PG-AUTO-1' && a.pr === 41901 && a.head === head)).toBe(true);
  const r1 = await runTick(makeView(nowMs), ports);
  expect(r1.signed).toEqual([]);
  expect(r1.desk?.submitted).toBe(1);
  const jobs = store.list();
  expect(jobs.length).toBe(1);
  expect(jobs[0]!.kind).toBe('pregate-light');
  expect(jobs[0]!.params.pr).toBe('41901');
  expect(jobs[0]!.params.head).toBe(head);

  // Immediate repeat tick inside cooldown window does not duplicate submit
  const rDup = await runTick(makeView(nowMs + 60_000), ports);
  expect(rDup.desk?.submitted).toBe(0);

  // Desk dispatches & executes pregate-light → canonical PREGATE-GREEN receipt lands
  dispatchOnce(store, kinds, {
    nowMs: nowMs + 120_000, runnerHost: 'hq0', alive: () => true, kill: () => {}, launch: () => 5001,
    room: (lane) => (lane === 'pregate' ? [{ host: 'vm3', free: 2 }] : []),
    registryHosts: () => new Set(['vm3']),
  });
  const outcome = runPregateLightJob(store.read(jobs[0]!.key)!, {
    stateRoot, seatState, timeoutMs: 60_000, now: () => nowMs + 180_000,
    ensureCommit: () => ({ ok: true }),
    runRemote: (h) => ({
      kind: 'done',
      rc: 0,
      stderr: '',
      stdout: [
        '__GATE_DESK_PREGATE_BEGIN__',
        JSON.stringify({
          head: h,
          grade: 'L2',
          focused: ['src/pg-auto.test.ts'],
          steps: [{ name: 'diff-check', exit: 0 }, { name: 'focused', exit: 0 }, { name: 'changed-tsc', exit: 0 }],
          focusedRaw: ' 3 pass\n 0 fail\n',
          failure: null,
        }),
        '__GATE_DESK_PREGATE_END__',
      ].join('\n'),
    }),
  });
  if ('busy' in outcome) throw new Error('unexpected busy');
  finish(store, jobs[0]!.key, 1, outcome, nowMs + 180_000);
  const landed = findSameHeadPregateReceipt(seatState, 41901, head)!;
  expect(landed).not.toBeNull();
  prFacts.set(41901, {
    ...prFacts.get(41901)!,
    receipt: { head: landed.head, dir: landed.dir, focusedFiles: landed.focused.length, focused: { pass: 3, fail: 0 }, grade: landed.grade, focusedExit: landed.focusedExit },
  });

  // Tick 2: butler collects the done pregate-light job and signs PG-AUTO-1 green
  const r2 = await runTick(makeView(nowMs + 240_000), ports);
  expect(r2.desk?.done).toBe(1);
  expect(r2.signed).toEqual(['PG-AUTO-1']);
  expect(cell.status).toBe('green');
}, 60_000); // a two-tick butler run: >5 s on a loaded gate host (msb1 load 40 · 10 s false RED on #44584)

test('GATE-DESK-PREGATE-LIGHT-KIND: fail-closed on missing commit, infra error, or malformed remote output', () => {
  const dir = mkdtempSync(join(tmpdir(), 'gate-desk-pregate-fail-')); dirs.push(dir);
  const stateRoot = join(dir, 'state');
  const seatState = join(dir, 'seat-state');
  const baseJob = {
    schema: 1, key: 'pregate-light-1234', kind: 'pregate-light', by: 'JUDGE-BUTLER',
    params: { pr: '41999', head: 'f'.repeat(40) }, status: 'running' as const, attempt: 1,
    submittedAt: '2026-12-02T01:00:00.000Z', queuedAt: '2026-12-02T01:00:00.000Z', updatedAt: '2026-12-02T01:00:00.000Z',
    host: 'vm2',
  };
  const missingCommit = runPregateLightJob(baseJob, {
    stateRoot, seatState, timeoutMs: 30_000,
    ensureCommit: () => ({ ok: false, why: 'commit missing' }),
    runRemote: () => { throw new Error('must not call remote'); },
  });
  expect('failed' in missingCommit && missingCommit.failed).toBe(true);
  expect(findSameHeadPregateReceipt(seatState, 41999, 'f'.repeat(40))).toBeNull();

  const infraErr = runPregateLightJob(baseJob, {
    stateRoot, seatState, timeoutMs: 30_000,
    ensureCommit: () => ({ ok: true }),
    runRemote: () => ({ kind: 'infra', reason: 'ssh-lost', stage: 'push' }),
  });
  expect('failed' in infraErr && infraErr.failed).toBe(true);

  const malformed = runPregateLightJob(baseJob, {
    stateRoot, seatState, timeoutMs: 30_000,
    ensureCommit: () => ({ ok: true }),
    runRemote: () => ({ kind: 'done', rc: 0, stdout: 'no structured markers', stderr: '' }),
  });
  expect('failed' in malformed && malformed.failed).toBe(true);
  expect(findSameHeadPregateReceipt(seatState, 41999, 'f'.repeat(40))).toBeNull();
});

test('STAGE-SLOTS-BY-PRESSURE (test stage): laneCap bounds pregate launches, laneHostOrder breaks ties, and recordTestStageSignal emits test rows', () => {
  const { recordTestStageSignal } = require('./live.js') as typeof import('./live.js');
  const { readStageSignals, stageSignalsPath } = require('../stage-slots/live.js') as typeof import('../stage-slots/live.js');
  const { stageSignals } = require('../stage-slots/index.js') as typeof import('../stage-slots/index.js');
  const dir = mkdtempSync(join(tmpdir(), 'gate-desk-stage-slots-')); dirs.push(dir);
  const store = fileDeskStore(join(dir, 'gate-desk'), () => 1_700_000_000_000);
  const h1 = '1'.repeat(40); const h2 = '2'.repeat(40); const h3 = '3'.repeat(40);
  submit(store, kinds, { kind: 'pregate-light', by: 'HAND-1', params: { pr: '101', head: h1 } }, 1_700_000_000_000);
  submit(store, kinds, { kind: 'pregate-light', by: 'HAND-2', params: { pr: '102', head: h2 } }, 1_700_000_001_000);
  submit(store, kinds, { kind: 'pregate-light', by: 'HAND-3', params: { pr: '103', head: h3 } }, 1_700_000_002_000);

  // Host room has 6 free slots total, but guardian test cap is 2 and prefers vm2 over vm1 on tie.
  const disp = dispatchOnce(store, kinds, {
    nowMs: 1_700_000_003_000,
    runnerHost: 'hq0',
    alive: () => true,
    kill: () => {},
    launch: () => 5555,
    room: (lane) => (lane === 'pregate' ? [{ host: 'vm1', free: 3 }, { host: 'vm2', free: 3 }] : []),
    laneCap: (lane) => (lane === 'pregate' ? 2 : null),
    laneHostOrder: (lane) => (lane === 'pregate' ? ['vm2', 'vm1'] : null),
  });
  expect(disp.launched.map((l) => l.host)).toEqual(['vm2', 'vm1']);
  expect(disp.queued['pregate-light']?.count).toBe(1);
  expect(disp.room.pregate).toBe(2);

  // Finish one done, mark one lost (timeout), and emit a busy event → test signal captures all three.
  finish(store, disp.launched[0]!.key, 1, { rc: 0, outTail: 'ok' }, 1_700_000_060_000);
  finish(store, disp.launched[1]!.key, 1, { rc: null, why: 'timeout 15m', failed: true }, 1_700_000_070_000);
  store.event({ ev: 'busy', key: disp.launched[0]!.key, host: 'vm2', why: 'busy' });
  const wrote = recordTestStageSignal(store, disp, dir, 1_700_000_120_000, 2);
  expect(wrote).toBe(true);
  const sigs = stageSignals(readStageSignals(stageSignalsPath(dir)), 'test');
  expect(sigs.length).toBe(1);
  expect(sigs[0]).toMatchObject({ stage: 'test', waiting: 1, cap: 2, done: 1, refused: { 'pregate-timeout': 1, 'desk-busy': 1 } });

  // Normal L2 RED pregate-light containing changed-tsc=0 must NOT count as pregate-timeout; torn events.jsonl line must not drop subsequent busy rows.
  submit(store, kinds, { kind: 'pregate-light', by: 'HAND-01', params: { pr: '203', head: '4'.repeat(40) } }, 1_700_000_130_000);
  const disp2 = dispatchOnce(store, kinds, {
    nowMs: 1_700_000_131_000,
    runnerHost: 'hq0',
    alive: () => true,
    kill: () => {},
    launch: () => 5556,
    room: (lane) => (lane === 'pregate' ? [{ host: 'vm1', free: 2 }] : []),
  });
  expect(disp2.launched.length).toBe(2);
  finish(store, disp2.launched[1]!.key, 1, { rc: 1, outTail: 'PREGATE-RED/203-444444444444-vm1 · RED · L2 · focused=1 changed-tsc=0' }, 1_700_000_140_000);
  const { appendFileSync } = require('node:fs') as typeof import('node:fs');
  appendFileSync(join(dir, 'gate-desk', 'events.jsonl'), `{broken json line\n${JSON.stringify({ ev: 'busy', key: disp2.launched[1]!.key, host: 'vm1', why: 'busy', at: new Date(1_700_000_145_000).toISOString() })}\n`);
  const wrote2 = recordTestStageSignal(store, disp2, dir, 1_700_000_150_000, null);
  expect(wrote2).toBe(true);
  const sigs2 = stageSignals(readStageSignals(stageSignalsPath(dir)), 'test');
  expect(sigs2.length).toBe(2);
  expect(sigs2[1]?.cap).toBe(2);
  expect(sigs2[1]?.refused).toEqual({ 'desk-busy': 1 });
});

// GATE-DESK-INFRA-REQUEUE (12-07 11:35 KST): pregate-wait 15 PRs · median 135 min — jobs that failed «infra push-failed» on a
// spot host without a mirror (and runners that died) sat failed / lost until a hand re-submitted them, and a second dead runner
// left #43640 lost at max_attempts for good.
test('GATE-DESK-INFRA-REQUEUE: the desk puts an infra outcome back in the queue on another host · bounded · never burns an attempt', () => {
  expect(kinds.desk.infraRequeueMax).toBe(2);
  expect(isInfraOutcome({ status: 'failed', result: { rc: null, why: 'infra push-failed rc=128: access rights @push' } })).toBe(true);
  expect(isInfraOutcome({ status: 'lost', result: { rc: null, why: 'runner pid 68829 gone' } })).toBe(true);
  expect(isInfraOutcome({ status: 'lost', result: { rc: null, why: 'past timeout 15m + grace' } })).toBe(false);
  expect(isInfraOutcome({ status: 'done', result: { rc: 1, why: 'infra x' } })).toBe(false);
  expect(isInfraOutcome({ status: 'failed', result: { rc: null, why: 'launch failed: runner gave no pid' } })).toBe(false);

  const dir = mkdtempSync(join(tmpdir(), 'gate-desk-infra-')); dirs.push(dir);
  const store = fileDeskStore(dir, () => 0);
  const sub = submit(store, kinds, { kind: 'pregate-light', by: 'OP', params: { pr: '43640', head: 'a'.repeat(40) } }, 0);
  let t = 1_000;
  const hosts = [{ host: 'spot1', free: 4 }, { host: 'minim5', free: 2 }];
  const deps = (launch: () => number) => ({ nowMs: t, runnerHost: 'hq0', alive: () => true, kill: () => {}, launch, room: (lane: string) => (lane === 'pregate' ? hosts : []), registryHosts: () => new Set(['spot1', 'minim5']) });
  dispatchOnce(store, kinds, deps(() => 11));
  expect(store.read(sub.job.key)!.host).toBe('spot1');
  finish(store, sub.job.key, 1, { rc: null, why: 'infra push-failed rc=128: Please make sure you have the correct access rights @push', failed: true }, t += 1_000);
  // next pass: back to the queue · spot1 avoided · attempt + 1 (the requester collects the new run) → minim5
  const r = dispatchOnce(store, kinds, deps(() => 12));
  expect(r.infraRequeued).toEqual([{ key: sub.job.key, avoid: 'spot1' }]);
  const j2 = store.read(sub.job.key)!;
  expect(j2.status).toBe('running');
  expect(j2.host).toBe('minim5');
  expect(j2.attempt).toBe(2);
  expect(j2.infraAttempts).toBe(1);
  expect(j2.params.avoid_hosts).toBe('spot1');
  // the runner on minim5 dies (lost · runner gone) → requeued again (2/2) · both hosts avoided → the lane still launches somewhere
  t += 1_000;
  const r3 = dispatchOnce(store, kinds, { ...deps(() => 13), alive: () => false });
  expect(r3.reaped.map((x) => x.why)).toEqual(['runner pid 12 gone']);
  expect(r3.infraRequeued?.[0]?.avoid).toBe('spot1,minim5');
  const j3 = store.read(sub.job.key)!;
  expect(j3.attempt).toBe(3);
  expect(j3.infraAttempts).toBe(2);
  expect(j3.status).toBe('running');
  // past infra_requeue_max: the desk and every requester leave the final failure in place.
  finish(store, sub.job.key, 3, { rc: null, why: 'infra invalid-commit', failed: true }, t += 1_000);
  const r4 = dispatchOnce(store, kinds, deps(() => 14));
  expect(r4.infraRequeued).toBeUndefined();
  expect(store.read(sub.job.key)!.status).toBe('failed');
  const again = submit(store, kinds, { kind: 'pregate-light', by: 'OP', params: { pr: '43640', head: 'a'.repeat(40) } }, t += 1_000);
  expect(again.requeued).toBe(false);
  expect(again.job.infraAttempts).toBe(2);
  expect(again.job.result?.why).toBe('infra invalid-commit');
});

test('GATE-DESK-INFRA-REQUEUE: land-run (no infra_requeue) and an old infra outcome stay as they are', () => {
  expect(kinds.kinds.get('pregate-light')!.infraRequeue).toBe(true);
  expect(kinds.kinds.get('land-run')!.infraRequeue).toBe(false);
  expect(kinds.kinds.get('land-finisher')!.infraRequeue).toBe(false);
  const dir = mkdtempSync(join(tmpdir(), 'gate-desk-infra-scope-')); dirs.push(dir);
  const store = fileDeskStore(dir, () => 0);
  const deps = { nowMs: 1_000, runnerHost: 'hq0', alive: () => true, kill: () => {}, launch: () => 31, room: () => [], registryHosts: () => new Set<string>() };
  const land = submit(store, kinds, { kind: 'land-run', by: 'land-graph', params: { pr: '9', head: 'd'.repeat(40), n: '1', retry: '0' } }, 0);
  store.write({ ...store.read(land.job.key)!, status: 'lost', result: { rc: null, why: 'runner pid 5 gone' }, endedAt: new Date(500).toISOString() });
  expect(dispatchOnce(store, kinds, deps).infraRequeued).toBeUndefined();
  expect(store.read(land.job.key)!.status).toBe('lost');
  expect(submit(store, kinds, { kind: 'land-run', by: 'land-graph', params: { pr: '9', head: 'd'.repeat(40), n: '1', retry: '0' } }, 2_000).requeued).toBe(false); // max_attempts 1 binds
  const old = submit(store, kinds, { kind: 'pregate-light', by: 'OP', params: { pr: '8', head: 'e'.repeat(40) } }, 0);
  store.write({ ...store.read(old.job.key)!, status: 'failed', result: { rc: null, why: 'infra push-failed rc=1' }, endedAt: new Date(0).toISOString() });
  expect(dispatchOnce(store, kinds, { ...deps, nowMs: 61 * 60_000 + 1 }).infraRequeued).toBeUndefined(); // past infra_requeue_window_min 60
  expect(store.read(old.job.key)!.status).toBe('failed');
});

test('ONE-ROOM: closed host losses stay local; open and unknown room losses remain conflicts', () => {
  const now = Date.parse('2026-12-15T02:32:00Z');
  const sample = (room: Array<{ host: string; free: number }>) => {
    const root = mkdtempSync(join(tmpdir(), 'one-room-')); dirs.push(root);
    const store = fileDeskStore(join(root, 'gate-desk'), () => now);
    const add = (pr: string, host: string, why: string, status: 'failed' | 'lost' = 'lost') => {
      const job = submit(store, kinds, { kind: 'pregate-light', by: 'OP', params: { pr, head: pr.padEnd(40, 'a') } }, now - 120_000).job;
      store.write({ ...job, host, status, endedAt: new Date(now - 60_000).toISOString(), result: { rc: null, why } });
    };
    add('1', 'a', 'past timeout 15m + grace');
    add('2', 'a', 'remote host overload', 'failed');
    add('3', 'b', 'past timeout 15m + grace');
    add('4', 'a', 'infra push-failed', 'failed');
    submit(store, kinds, { kind: 'pregate-light', by: 'OP', params: { pr: '5', head: 'e'.repeat(40) } }, now - 1000);
    const report = dispatchOnce(store, kinds, { nowMs: now, runnerHost: 'hq', alive: () => true, kill: () => {}, launch: () => 42,
      room: lane => lane === 'pregate' ? room : [] });
    expect(recordTestStageSignal(store, report, root, now, 8)).toBe(true);
    return (readStageSignals(stageSignalsPath(root)) as Array<{ hostLoss?: Record<string, number>; refused: Record<string, number> }>).at(-1)!;
  };
  const closed = sample([{ host: 'b', free: 3 }]);
  expect(closed.hostLoss).toEqual({ a: 2 });
  expect(closed.refused).toEqual({ 'pregate-timeout': 1 });
  const unknown = sample([]);
  expect(unknown.hostLoss).toBeUndefined();
  expect(unknown.refused).toEqual({ 'pregate-timeout': 2, 'host-overload': 1 });
});

test('GOAL-LAND-REPAIR-61595-PROOF runs on both simulation engines', async () => {
  const root = mkdtempSync(join(tmpdir(), 'repair-61595-'));
  try {
    const result = await runSimWorlds({ worldId: 'supervisors', only: 'GOAL-LAND-REPAIR-61595-PROOF', engine: 'both', stateRoot: root, runId: 'proof', seed: 1, expectBaseFile: null, isolate: 'inline' });
    expect(result.scenarios.map(row => [row.engine, row.verdict, row.diffFirstLine])).toEqual([
      ['legacy', 'pass', null],
      ['graph', 'pass', null],
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 60_000);

test('ONE-ROOM: liveDispatch reads pregate room even when no pregate-light jobs are queued', () => {
  const { liveDispatch } = require('./live.js') as typeof import('./live.js');
  const now = Date.parse('2026-12-15T02:32:00Z');
  const root = mkdtempSync(join(tmpdir(), 'one-room-live-')); dirs.push(root);
  const store = fileDeskStore(join(root, 'gate-desk'), () => now);
  for (const [pr, host, why, status] of [['1', 'a', 'past timeout 15m + grace', 'lost'], ['2', 'a', 'remote host overload', 'failed']] as const) {
    const job = submit(store, kinds, { kind: 'pregate-light', by: 'OP', params: { pr, head: pr.padEnd(40, 'a') } }, now - 120_000).job;
    store.write({ ...job, host, status, endedAt: new Date(now - 60_000).toISOString(), result: { rc: null, why } });
  }
  liveDispatch(root, now, { room: lane => lane === 'pregate' ? [{ host: 'b', free: 3 }] : [], laneCap: () => 8, launch: () => 42 });
  const row = (readStageSignals(stageSignalsPath(root)) as Array<{ hostLoss?: Record<string, number>; refused: Record<string, number> }>).at(-1)!;
  expect(row.hostLoss).toEqual({ a: 2 });
  expect(row.refused).toEqual({});
});

test('GATE-DESK-INFRA-REQUEUE: the test-stage signal does not read an infra outcome as host-overload / pregate-timeout', () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'gate-desk-infra-sig-')); dirs.push(stateRoot);
  const store = fileDeskStore(join(stateRoot, 'gate-desk'), () => 0);
  const nowMs = Date.parse('2026-12-07T03:00:00Z');
  const ended = new Date(nowMs - 60_000).toISOString();
  const mk = (pr: string, status: 'failed' | 'lost', why: string) => {
    const j = submit(store, kinds, { kind: 'pregate-light', by: 'OP', params: { pr, head: pr.padEnd(40, 'f') } }, nowMs - 120_000).job;
    store.write({ ...j, status, result: { rc: null, why }, endedAt: ended });
  };
  mk('101', 'failed', 'infra push-failed rc=128: Please make sure you have the correct access rights @push');
  mk('102', 'lost', 'runner pid 68829 gone');
  mk('103', 'failed', 'remote host overload (load 30)');
  mk('104', 'lost', 'past timeout 15m + grace');
  expect(recordTestStageSignal(store, { at: new Date(nowMs).toISOString(), reaped: [], launched: [], queued: {}, running: 0, room: { pregate: 2 }, removed: 0 }, stateRoot, nowMs, 2)).toBe(true);
  const rows = readStageSignals(stageSignalsPath(stateRoot)) as Array<{ refused?: Record<string, number> }>;
  expect(rows.at(-1)?.refused).toEqual({ 'host-overload': 1, 'pregate-timeout': 1 });
});

test('ONE-ROOM closed host losses are local; open and unknown room losses remain global', () => {
  const root = mkdtempSync(join(tmpdir(), 'one-room-')); dirs.push(root);
  const now = Date.parse('2026-12-15T02:32:00Z');
  const store = fileDeskStore(join(root, 'gate-desk'), () => now);
  for (const [pr, host, why] of [['101', 'a', 'timeout'], ['102', 'a', 'timeout'], ['103', 'a', 'overload'], ['104', 'b', 'timeout'], ['105', 'a', 'infra push-failed']] as const) {
    const job = submit(store, kinds, { kind: 'pregate-light', by: 'OP', params: { pr, head: pr.padEnd(40, 'a') } }, now - 120_000).job;
    store.write({ ...job, host, status: 'failed', endedAt: new Date(now - 60_000).toISOString(), result: { rc: null, why } });
  }
  const report = { at: new Date(now).toISOString(), reaped: [], launched: [], queued: {}, running: 0, room: { pregate: 1 }, removed: 0 };
  expect(recordTestStageSignal(store, report, root, now, 8, { a: 'overloaded' })).toBe(true);
  const row = readStageSignals(stageSignalsPath(root)).at(-1) as { hostLoss: Record<string, number>; refused: Record<string, number> };
  expect(row.hostLoss).toEqual({ a: 3 });
  expect(row.refused).toEqual({ 'pregate-timeout': 1 });
  const other = mkdtempSync(join(tmpdir(), 'one-room-unknown-')); dirs.push(other);
  expect(recordTestStageSignal(store, report, other, now, 8, {})).toBe(true);
  const unknown = readStageSignals(stageSignalsPath(other)).at(-1) as { hostLoss?: Record<string, number>; refused: Record<string, number> };
  expect(unknown.hostLoss).toBeUndefined();
  expect(unknown.refused).toEqual({ 'pregate-timeout': 3, 'host-overload': 1 });
});

test('ONE-ROOM: only a known closed host loses its own failed pregates', () => {
  for (const [room, expected, hostLoss] of [
    [{ A: 0, B: 2 }, { 'pregate-timeout': 1, 'host-overload': 1 }, { A: 2 }],
    [{ A: 1, B: 2 }, { 'pregate-timeout': 2, 'host-overload': 2 }, {}],
    [{}, { 'pregate-timeout': 2, 'host-overload': 2 }, {}],
  ] as const) {
    const root = mkdtempSync(join(tmpdir(), 'one-room-')); dirs.push(root);
    const now = Date.parse('2026-12-15T02:32:00Z');
    const store = fileDeskStore(join(root, 'gate-desk'), () => now);
    const mk = (pr: string, host: string, status: 'lost' | 'failed', why: string) => {
      const job = submit(store, kinds, { kind: 'pregate-light', by: 'OP', params: { pr, head: pr.padEnd(40, 'f') } }, now - 120_000).job;
      store.write({ ...job, host, status, result: { rc: null, why }, endedAt: new Date(now - 60_000).toISOString() });
    };
    mk('101', 'A', 'lost', 'past timeout 15m + grace');
    mk('102', 'A', 'failed', 'remote host overload');
    mk('103', 'B', 'lost', 'past timeout 15m + grace');
    mk('104', 'B', 'failed', 'remote host overload');
    mk('105', 'A', 'failed', 'infra push-failed rc=128');
    const report = { at: new Date(now).toISOString(), reaped: [], launched: [], queued: {}, running: 0, room: { pregate: 2 }, removed: 0 };
    expect(recordTestStageSignal(store, report, root, now, 8, room)).toBe(true);
    const rows = readStageSignals(stageSignalsPath(root)) as Array<{ refused: Record<string, number>; hostLoss?: Record<string, number> }>;
    expect(rows.at(-1)?.refused).toEqual(expected);
    expect(rows.at(-1)?.hostLoss ?? {}).toEqual(hostLoss);
    const { stageSlotsTick } = require('../stage-slots/index.js') as typeof import('../stage-slots/index.js');
    const { liveStageSlotsPolicy } = require('../stage-slots/live.js') as typeof import('../stage-slots/live.js');
    const hosts = ['A', 'B'].map(host => ({ host, ok: true, why: '', capacity: null, active: 0 }));
    const tick = stageSlotsTick({ now, policy: liveStageSlotsPolicy(), hosts: [], testHosts: hosts, ghShareLeft: 1,
      prev: { stages: { test: { cap: 8 } } }, signalRows: rows });
    expect((tick.snapshot.stages.test as { cap: number }).cap).toBe(Object.keys(hostLoss).length ? 8 : 6);
  }
});

test('GATE-DESK-INFRA-REQUEUE: a real red is not requeued and timeout submit still respects max_attempts', () => {
  const dir = mkdtempSync(join(tmpdir(), 'gate-desk-infra-red-')); dirs.push(dir);
  const store = fileDeskStore(dir, () => 0);
  const sub = submit(store, kinds, { kind: 'pregate-light', by: 'OP', params: { pr: '1', head: 'b'.repeat(40) } }, 0);
  const deps = { nowMs: 1_000, runnerHost: 'hq0', alive: () => true, kill: () => {}, launch: () => 21, room: (lane: string) => (lane === 'pregate' ? [{ host: 'm1', free: 2 }] : []), registryHosts: () => new Set(['m1']) };
  dispatchOnce(store, kinds, deps);
  finish(store, sub.job.key, 1, { rc: 1, outTail: 'PREGATE-RED' }, 2_000);
  expect(dispatchOnce(store, kinds, { ...deps, nowMs: 3_000 }).infraRequeued).toBeUndefined();
  expect(store.read(sub.job.key)!.status).toBe('done');
  // a timeout-lost job at max_attempts is not re-opened by submit
  const sub2 = submit(store, kinds, { kind: 'pregate-light', by: 'OP', params: { pr: '2', head: 'c'.repeat(40) } }, 0);
  store.write({ ...store.read(sub2.job.key)!, status: 'lost', attempt: 2, result: { rc: null, why: 'past timeout 15m + grace' } });
  expect(submit(store, kinds, { kind: 'pregate-light', by: 'OP', params: { pr: '2', head: 'c'.repeat(40) } }, 5_000).requeued).toBe(false);
  expect(dispatchOnce(store, kinds, { ...deps, nowMs: 6_000 }).infraRequeued?.map(x => x.key)).toEqual([sub2.job.key]);
});

test('a facts job sends the pull request commits this computer holds', () => {
  const head = 'a'.repeat(40), old = 'b'.repeat(40);
  expect(commitsToSend([head, old], () => true)).toEqual([head, old]);
  expect(commitsToSend([head, old], sha => sha === head)).toEqual([head]);
  expect(commitsToSend([head, head, undefined, 'none', '--all'], () => true)).toEqual([head]);
});

test('pr-facts accepts a measured remote block, requeues infra and fences stale publication', () => {
  const dir = mkdtempSync(join(tmpdir(), 'gate-desk-pr-facts-')); dirs.push(dir);
  const store = fileDeskStore(dir, () => 0);
  const i = { pr: 42, head: 'a'.repeat(40), old: null, policyHash: 'd'.repeat(64), build: 'b'.repeat(40), main: 'c'.repeat(40) };
  const { job } = submit(store, kinds, { kind: 'pr-facts', by: 'OP', params: prFactsJobParams(i) }, 0);
  const host = 'worker';
  const active = { ...job, host, status: 'running' as const, attempt: 2 };
  store.write(active);
  const remote = { kind: 'ran' as const, rc: 0, stderr: Buffer.alloc(0), stdout: Buffer.alloc(0), commit: i.build, host, ms: 1 };
  const missing = runPrFactsJob(active, () => ({ ...remote, rc: 1, stderr: Buffer.from('Commit unavailable for PR #42') }));
  expect(missing).toEqual({ rc: 1, failed: true, why: 'infra PR facts worker: Commit unavailable for PR #42' });
  expect(isInfraOutcome({ status: 'failed', result: { rc: 1, why: 'infra PR facts worker: Commit unavailable for PR #42' } })).toBe(true);
  const payload = { inputFp: makeInputFp(i), result: { ownChangeOk: true, ownScenes: [], diffScenes: [] }, reasons: ['Measured'] };
  expect(runPrFactsJob(active, (build, argv) => {
    expect(build).toBe(i.build);
    expect(argv).toEqual(['bun', 'src/kit/pr-facts/worker.ts', JSON.stringify(active.params)]);
    return { ...remote, stdout: Buffer.from(`setup\n${PR_FACTS_BEGIN}\n${JSON.stringify(payload)}\n${PR_FACTS_END}\n`) };
  })).toMatchObject({ envelope: { ...i, ...payload, host, jobKey: job.key, attempt: 2 } });
  let published = 0;
  const publish = () => { published++; return 'receipt'; };
  finish(store, job.key, 1, { rc: 0 }, 1, publish);
  expect(published).toBe(0);
  expect(finish(store, job.key, 2, { rc: 0 }, 1, publish)?.result?.receiptPath).toBe('receipt');
  expect(published).toBe(1);
});

test('merged ready-head scene exercises both retry contracts', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'gate-desk-ready-scene-')); dirs.push(dir);
  const result = await simWorldScenarios[0]!.run({ universeRoot: dir, recorder: { event: () => {} } } as never);
  expect(result).toEqual({ ok: true });
});

test('runner loss burst holds only pregate on that host, survives ticks and expires', () => {
  const dir = mkdtempSync(join(tmpdir(), 'gate-desk-loss-')); dirs.push(dir);
  let now = 1_000_000;
  const store = fileDeskStore(dir, () => now);
  const add = (pr: string) => submit(store, kinds, { kind: 'pregate-light', by: 'TC', params: { pr, head: 'abc' } }, now);
  let runnersAlive = false;
  const deps = () => ({ nowMs: now, runnerHost: 'hq', alive: () => runnersAlive, kill: () => {}, launch: () => 7,
    room: () => [{ host: 'minim5', free: 10 }], registryHosts: () => new Set(['minim5']) });
  for (let i = 0; i < 3; i++) add(String(i));
  expect(dispatchOnce(store, kinds, deps()).launched.length).toBe(3);
  now += 60_000;
  add('new');
  expect(dispatchOnce(store, kinds, deps()).launched).toEqual([]);
  now += 60_000;
  expect(dispatchOnce(store, kinds, deps()).launched).toEqual([]);
  const rows = readFileSync(join(dir, 'events.jsonl'), 'utf8').trim().split('\n').map((s) => JSON.parse(s));
  expect(rows.filter((r) => r.ev === 'runner-loss-host-hold').map((r) => r.host)).toEqual(['minim5']);
  now += 29 * 60_000;
  expect(dispatchOnce(store, kinds, deps()).launched.length).toBe(1); // the new job can use the recovered host
  runnersAlive = true;
  add('another-new');
  // The fresh check can run after the hold; the three retries must wait for another host.
  expect(dispatchOnce(store, kinds, deps()).launched.length).toBe(1);
  expect(store.list().filter(j => j.status === 'queued').length).toBe(3);
  const elsewhere = dispatchOnce(store, kinds, { ...deps(), alive: () => true, room: () => [{ host: 'other', free: 10 }], registryHosts: () => new Set(['other', 'minim5']) });
  expect(elsewhere.launched.length).toBe(3); // the three failed checks need a different host
});

// HOST-HEALTH-ONE-WRITER-GUARDIAN: the desk reports transport failures to the guardian's observation stream — a refused push
// (permission · non-fast-forward) reached the host and is not one.
test('infraHostObservation: push-failed rc=128 / ssh timeout are transport observations · permission refusals and non-infra are not', () => {
  const failed = (why: string, host: string | null = 'vmx') => ({ status: 'failed' as const, ...(host ? { host } : {}), result: { rc: 1, why } });
  expect(infraHostObservation(failed('infra push-failed rc=128: fatal: Could not read from remote repository.'))).toMatchObject({ host: 'vmx', signal: 'push', ok: false, rc: 128 });
  expect(infraHostObservation(failed('infra ssh: connect to host port 22: Operation timed out'))).toMatchObject({ signal: 'ssh', rc: 1 });
  expect(infraHostObservation(failed('infra push-failed rc=128: remote: Permission to mirror denied'))).toBeNull();
  expect(infraHostObservation(failed('infra push-failed rc=1: ! [rejected] non-fast-forward'))).toBeNull();
  expect(infraHostObservation(failed('tsc red: 3 errors'))).toBeNull();
  // DESK-RUN-TIMEOUT-NOT-TRANSPORT: a run that used its whole budget on the host is load, not an ssh transport failure
  expect(infraHostObservation(failed('infra ssh rc=null SystemError: spawnSync ssh ETIMEDOUT: __GATE_REMOTE_INFRA=run-timeout @ssh'))).toBeNull();
  expect(infraHostObservation(failed('infra ssh: connect to host run-timeout-01 port 22: Operation timed out'))).toMatchObject({ signal: 'ssh' });
  expect(infraHostObservation(failed('infra push-failed rc=128', null))).toBeNull();
});

test('empty pool separates a held spot, an unfilled ask, budget and an empty catalog', () => {
  const { emptyPoolReason, parseCapacityPolicy } = require('./capacity.js') as typeof import('./capacity.js');
  const { loadReadinessPolicy } = require('../host-readiness/index.js') as typeof import('../host-readiness/index.js');
  const req = { lane: 'pregate' };
  const spots = { gate: { policy: loadReadinessPolicy(), done: null }, roles: new Map([[req.lane, 'gate']]), hosts: [] };
  const held = { host: 'fixture', source: 'ledger', preemptible: true, roles: ['gate'], paid: true, paidApproved: true,
    hq: false, priority: 1, health: 'healthy', ncpu: null, note: null,
    readiness: { verdict: 'not-ready', at: '2026-12-19T12:00:00Z', failed: ['node_modules'] } } as const;
  const result = emptyPoolReason(req, { ...spots, hosts: [held] }, 1, false);
  expect(result.cls).toBe('spot-held-readiness');
  expect(result.detail).toContain('fixture (readiness not-ready: node_modules)');
  for (const excluded of [{ state: 'retired' }, { state: 'removed' }, { health: 'unhealthy' }, { health: 'reserved' }, { registryHealth: 'unmeasured' }] as const) {
    expect(emptyPoolReason(req, { ...spots, hosts: [{ ...held, ...excluded }] }, 1, false).cls).toBe('no-spot-ready');
  }
  expect(emptyPoolReason(req, spots, undefined, false)).toEqual({ cls: 'no-spot-ready', detail: 'paid pool unknown' });
  const unfilled = emptyPoolReason(req, spots, 1, false);
  expect(unfilled.cls).toBe('no-spot-ready');
  expect(unfilled.detail).toContain('deskAsk');
  expect(unfilled.detail).not.toContain('forwarded');
  expect(emptyPoolReason(req, spots, 1, true).cls).toBe('budget');
  expect(emptyPoolReason(req, spots, 0, false).cls).toBe('catalog-empty');
  const yaml = readFileSync(resolve(import.meta.dir, '../../../graphs/policies/job-kinds.yaml'), 'utf8');
  const threshold = (v: string) => parseCapacityPolicy(yaml.replace(/refusal_card_after: .*/, v)).refusalCardAfter;
  expect([threshold(''), threshold('refusal_card_after: 0'), threshold('refusal_card_after: 5')]).toEqual([3, 1, 5]);
});

test('a question about a landed pull request is not ended because that pull request is closed (LANDED-QUESTION-STAYS)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'gate-desk-landed-')); dirs.push(dir);
  const store = fileDeskStore(dir, () => 0);
  const ask = (by: string, pr: string) => submit(store, kinds, { kind: 'cheap-check', by, params: { pr, head: pr.repeat(40), main: '9'.repeat(40) } }, 0).job.key;
  const landed = ask('landed-red', '1'), train = ask('land-train', '2');
  const ended = cancelStaleHeadJobs(store, kinds, () => ({ fetchedAtMs: 1_000, heads: new Map() }), 2_000, 'hq0', () => {});
  expect(ended.map(e => e.key)).toEqual([train]);
  expect(store.read(landed)?.status).toBe('queued');
  const compareStore = fileDeskStore(mkdtempSync(join(tmpdir(), 'gate-desk-hand-compare-')), () => 0);
  dirs.push(compareStore.root);
  const cmp = submit(compareStore, kinds, { kind: 'cheap-check', by: 'hand-line', params: { pr: '3', head: 'c'.repeat(40), main: '1'.repeat(40) } }, 0).job;
  let reads = 0;
  expect(cancelStaleHeadJobs(compareStore, kinds, () => { reads += 1; return { fetchedAtMs: 1_000, heads: new Map() }; }, 2_000, 'hq0', () => {})).toEqual([]);
  expect(reads).toBe(0);
  expect(compareStore.read(cmp.key)?.status).toBe('queued');
});

test('cheap-check runs at most one check per server at a time through desk placement', () => {
  const dir = mkdtempSync(join(tmpdir(), 'gate-desk-cheap-one-')); dirs.push(dir);
  const store = fileDeskStore(dir, () => 0);
  submit(store, kinds, { kind: 'cheap-check', by: 'hand-line', params: { pr: '1', head: 'a'.repeat(40), main: '1'.repeat(40) } }, 0);
  submit(store, kinds, { kind: 'cheap-check', by: 'hand-line', params: { pr: '2', head: 'b'.repeat(40), main: '1'.repeat(40) } }, 1);
  const deps = { nowMs: 1_000, runnerHost: 'hq0', alive: () => true, kill: () => {}, launch: () => 21, room: () => [{ host: 'srv-1', free: 4 }] };
  const first = dispatchOnce(store, kinds, deps);
  expect(first.launched).toHaveLength(1);
  expect(first.launched[0]?.host).toBe('srv-1');
  const second = dispatchOnce(store, kinds, { ...deps, nowMs: 2_000 });
  expect(second.launched).toHaveLength(0);
});

test('e4BusyWhy separates pure busy from push-failed, mixed, and non-door errors', () => {
  const { e4BusyWhy } = require('./live.js') as typeof import('./live.js');
  expect(e4BusyWhy('등록 시험 호스트 어디에도 닿지 않았다 — 실행·기록·근거 0: spot1(busy (2 slots))')).toBe('host busy: spot1(busy (2 slots))');
  expect(e4BusyWhy('등록 시험 호스트 어디에도 닿지 않았다 — 실행·기록·근거 0: spot1(busy)')).toBe('host busy: spot1(busy)');
  expect(e4BusyWhy('등록 시험 호스트 어디에도 닿지 않았다 — 실행·기록·근거 0: spot1(push-failed rc=128)')).toBeNull();
  expect(e4BusyWhy('등록 시험 호스트 어디에도 닿지 않았다 — 실행·기록·근거 0: spot1(push-failed) · spot2(busy (2 slots))')).toBeNull();
  expect(e4BusyWhy('Reserved test host unavailable')).toBeNull();
  expect(e4BusyWhy('')).toBeNull();
});

test('LANDLINE: a timed-out pregate is retried by the desk up to the infra limit', () => {
  const dir = mkdtempSync(join(tmpdir(), 'gate-desk-timeout-retry-')); dirs.push(dir);
  const store = fileDeskStore(dir, () => 0);
  const job = submit(store, kinds, { kind: 'pregate-light', by: 'TRAIN', params: { pr: '42', head: 'a'.repeat(40) } }, 0).job;
  const deps = { nowMs: 1_000, runnerHost: 'hq', alive: () => false, kill: () => {}, launch: () => 9, room: () => [] };
  for (let attempt = 1; attempt <= 3; attempt++) {
    store.write({ ...store.read(job.key)!, status: 'lost', attempt, endedAt: new Date(500).toISOString(), result: { rc: null, why: 'past timeout 15m × 2' } });
    dispatchOnce(store, kinds, deps);
    expect(store.read(job.key)!.status).toBe(attempt < 3 ? 'queued' : 'lost');
  }
});
