// GATE-DESK kit — the shipped kinds parse, a malformed pack throws, the launchKey depends only on the dedupe params, and the
// e4 room is narrowed to the nexus host registry (the evidence door's test hosts).
import { afterEach, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { collect, deskRepeatDiagnosis, dispatchOnce, fileDeskStore, finish, launchKey, launchZeroIncidents, nextLaunchZero, parseJobKinds, requeueBusy, submit } from './index.js';
import { runPregateLightJob } from './live.js';
import { findSameHeadPregateReceipt, readPregateReceipt } from '../receipt/index.js';
import { planTick, runTick, type ButlerPorts, type ButlerView, type DeskPort } from '../../judge-butler/body.js';
import type { CellIn, PrFacts } from '../../judge-butler/done-when.js';
import { fileMemory } from '../../judge-butler/memory.js';

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const kinds = parseJobKinds(readFileSync(resolve(import.meta.dir, '../../../graphs/policies/job-kinds.yaml'), 'utf8'));

test('shipped kinds: pregate-light, e4-evidence, sim-scene, phase-dryrun, land-run, risk-dryrun with their dedupe fields', () => {
  expect([...kinds.kinds.keys()]).toEqual(['pregate-light', 'e4-evidence', 'sim-scene', 'phase-dryrun', 'land-run', 'risk-dryrun']);
  expect([...kinds.kinds.values()].map((k) => `${k.id}:${k.wired}:${k.room}`)).toEqual(['pregate-light:true:lane', 'e4-evidence:true:lane', 'sim-scene:true:lane', 'phase-dryrun:false:lane', 'land-run:true:requester', 'risk-dryrun:true:requester']);
  expect(kinds.kinds.get('land-run')!.dedupe).toEqual(['pr', 'head', 'n', 'retry']);
  expect(kinds.kinds.get('pregate-light')!.dedupe).toEqual(['pr', 'head']);
  expect(kinds.kinds.get('pregate-light')!.lane).toBe('pregate');
  expect(kinds.kinds.get('pregate-light')!.hostRegistry).toBe(true);
  expect(kinds.kinds.get('e4-evidence')!.dedupe).toEqual(['cell', 'build']);
  expect(kinds.kinds.get('e4-evidence')!.hostRegistry).toBe(true);
  expect(kinds.kinds.get('sim-scene')!.hostRegistry).toBe(false);
});

test('a declared seat (wired: false) refuses submit with the reason', () => {
  const dir = mkdtempSync(join(tmpdir(), 'gate-desk-kit-')); dirs.push(dir);
  expect(() => submit(fileDeskStore(dir, () => 0), kinds, { kind: 'phase-dryrun', by: 'COS', params: { plan: 'p1', build: 'abc' } }, 0)).toThrow('not wired yet');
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

test('e4-evidence lands only on a registry host; sim-scene may use any room host', () => {
  const dir = mkdtempSync(join(tmpdir(), 'gate-desk-kit-')); dirs.push(dir);
  const store = fileDeskStore(dir, () => 0);
  submit(store, kinds, { kind: 'e4-evidence', by: 'JUDGE-BUTLER', params: { cell: 'C-1', build: 'abc', version: '0.4.3' } }, 0);
  submit(store, kinds, { kind: 'sim-scene', by: 'JUDGE-BUTLER', params: { world: 'w', scene: 's', pr: '1', head: 'h' } }, 0);
  const r = dispatchOnce(store, kinds, { nowMs: 1, runnerHost: 'hq', alive: () => true, kill: () => {}, launch: () => 7,
    room: () => [{ host: 'vm1', free: 1 }, { host: 'vm3', free: 1 }], registryHosts: () => new Set(['vm3']) });
  expect(r.launched.map((l) => `${l.kind}@${l.host}`).sort()).toEqual(['e4-evidence@vm3', 'sim-scene@vm1']);
});

test('GATE-DESK-LAUNCH-ZERO: an empty host registry with room 9 launches nothing → stalled lanes with the reason (12-03 HQ)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'gate-desk-kit-')); dirs.push(dir);
  const store = fileDeskStore(dir, () => 0);
  submit(store, kinds, { kind: 'pregate-light', by: 'TC', params: { pr: '1', head: 'a'.repeat(40) } }, 0);
  submit(store, kinds, { kind: 'e4-evidence', by: 'JUDGE-BUTLER', params: { cell: 'C-1', build: 'abc', version: '0.4.3' } }, 0);
  const deps = { nowMs: 1, runnerHost: 'hq', alive: () => true, kill: () => {}, launch: () => 7, room: () => [{ host: 'mbp', free: 2 }, { host: 'aws2', free: 5 }] };
  const r = dispatchOnce(store, kinds, { ...deps, registryHosts: () => new Set<string>() });
  expect(r.launched).toEqual([]);
  expect(r.room).toEqual({ pregate: 7, 'test-run': 7 });
  expect(Object.keys(r.stalled ?? {}).sort()).toEqual(['pregate', 'test-run']);
  expect(r.stalled!.pregate!.why.startsWith('registry-empty: lane pregate')).toBe(true);
  expect(r.stalled!.pregate!.queued).toBe(1);
  // room hosts the registry does not know → registry-miss (host names listed)
  const miss = dispatchOnce(store, kinds, { ...deps, registryHosts: () => new Set(['msb1', 'minim5']) });
  expect(miss.stalled!['test-run']!.why).toBe('registry-miss: lane test-run — room hosts aws2,mbp are not in the nexus host registry');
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
  expect(parseJobKinds('version: 1\nkinds: {}\ndesk: { lost_grace_min: 2, keep_done_min: 1, submit_per_tick_max: 1 }\n').desk.launchZeroTicksMax).toBeNull();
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
});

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
  expect(sigs[0]).toMatchObject({ stage: 'test', waiting: 1, cap: 2, done: 1, refused: { 'pregate-timeout': 1, 'host-overload': 1 } });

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
  expect(sigs2[1]?.refused).toEqual({ 'host-overload': 1 });
});
