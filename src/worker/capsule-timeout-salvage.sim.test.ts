// CHILD-HARNESS-TIMEOUT-SALVAGE sim pack (fleet 12-04: 3 capsules past goal_timeout_min ended «timeout», finished work never
// pushed). Literal expectations (rule 11).
//   T1 the batch's timeout stop names itself · a timeout stop is salvaged · a supervisor / abort stop is not
//   T2 the leftover work is found where the graph engine left it (its own self-implement checkout), else the capsule worktree
//   T3 REAL driver: a capsule stopped by the goal timeout with a dirty tree → commit · push capsule/<id> · draft PR → the result
//      carries that PR · a supervisor's stop on the same capsule pushes nothing
//   T4 REAL batch: a timed-out capsule whose result carries the salvaged PR → envelope done with CHILD_RESULT <id> pr=<n> (the
//      fleet conductor's harvest reads it) · a timed-out capsule without a PR stays «timeout»
import { expect, test } from 'bun:test';
import type { ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { childResultOf } from '../kit/fleet-conductor/index.js';
import { GOAL_TIMEOUT_STOP, isGoalTimeoutStop, needsSalvagePush, salvageCheckout } from './capsule-salvage-push.js';
import { batchSlots, runFleetBatch, type FleetBatchPolicy, type RunFleetBatchInput } from './fleet-batch.js';
import { createChildHarnessFleetDriver, type ChildHarnessHost } from './fleet-child-harness.js';
import { loadWorkerFleetPolicy } from './fleet.js';

const blocked = (reason: string) => ({ state: 'blocked' as const, turns: 1, sessionId: 'S1', reply: '', reason });

test('T1 the timeout stop names itself · salvaged like a budget end · a supervisor or abort stop is not pushed', () => {
  expect(GOAL_TIMEOUT_STOP).toBe('goal timeout');
  expect(isGoalTimeoutStop('goal timeout: over 90 min')).toBe(true);
  expect(isGoalTimeoutStop('batch stopped')).toBe(false);
  expect(isGoalTimeoutStop(null)).toBe(false);
  // the driver passes stopped = «a stop that is not the goal timeout»
  expect(needsSalvagePush(blocked('stopped: goal timeout: over 90 min'), !isGoalTimeoutStop('goal timeout: over 90 min'))).toBe(true);
  expect(needsSalvagePush(blocked('stopped: batch stopped'), !isGoalTimeoutStop('batch stopped'))).toBe(false);
});

test('T2 unreadable worktrees are skipped; salvage uses the first readable self-implement checkout with work or the capsule worktree', () => {
  const state: Record<string, { dirty: string; ahead: string }> = {
    '/wt/c1.worktrees/self-impl-a': { dirty: '', ahead: '0\n' },
    '/wt/c1.worktrees/self-impl-b': { dirty: '', ahead: '3\n' },
  };
  const calls: string[] = [];
  const git = (cwd: string, args: readonly string[]): string => {
    calls.push(`${cwd} ${args.join(' ')}`);
    if (!state[cwd]) throw new Error('not a git repository');
    return args[0] === 'status' ? state[cwd]!.dirty : state[cwd]!.ahead;
  };
  expect(salvageCheckout('/wt/c1', ['/gone', '/wt/c1.worktrees/self-impl-a', '/wt/c1.worktrees/self-impl-b'], 'base0', 'origin', git)).toBe('/wt/c1.worktrees/self-impl-b');
  expect(calls).toEqual([
    '/gone status --porcelain',
    '/wt/c1.worktrees/self-impl-a status --porcelain',
    '/wt/c1.worktrees/self-impl-a rev-list --count HEAD --not base0 origin/HEAD',
    '/wt/c1.worktrees/self-impl-b status --porcelain',
    '/wt/c1.worktrees/self-impl-b rev-list --count HEAD --not base0 origin/HEAD',
  ]);
  state['/wt/c1.worktrees/self-impl-a']!.dirty = ' M src/x.ts\n';
  expect(salvageCheckout('/wt/c1', ['/wt/c1.worktrees/self-impl-a'], 'base0', 'origin', git)).toBe('/wt/c1.worktrees/self-impl-a');
  expect(salvageCheckout('/wt/c1', [], 'base0', 'origin', git)).toBe('/wt/c1');
  // If every self-implement checkout is unreadable, salvage falls back to the capsule checkout that owns the run.
  expect(salvageCheckout('/wt/c1', ['/gone', '/wt/c1.worktrees/missing'], 'base0', 'origin', git)).toBe('/wt/c1');
});

/** A capsule child that works until it is killed (the goal timeout). */
function hangingHost(pushed: string[], prUrl: string, failPush = false): ChildHarnessHost {
  // The capsule already has one commit; the dirty tree below is a separate uncommitted change to salvage.
  let dirty = true; let ahead = 1;
  return {
    git: (_cwd, args) => {
      if (args[0] === 'worktree' && args[1] === 'add') { mkdirSync(args[4]!, { recursive: true }); return ''; }
      if (args[0] === 'worktree' && args[1] === 'remove') { rmSync(args.at(-1)!, { recursive: true, force: true }); return ''; }
      if (args[0] === 'rev-parse') return 'base0\n';
      if (args[0] === 'status') return dirty ? ' M src/x.ts\n' : '';
      if (args.includes('commit')) { dirty = false; ahead += 1; return ''; }
      if (args[0] === 'rev-list') return args[1] === '--count' ? `${ahead}\n` : '';
      if (args[0] === 'push') { pushed.push(args.at(-1)!); if (failPush) throw new Error('remote rejected'); return ''; }
      if (args[0] === 'symbolic-ref') return 'origin/main\n';
      return '';
    },
    start() {
      const child = new EventEmitter() as EventEmitter & { stdout: EventEmitter; stderr: EventEmitter; kill: () => boolean };
      child.stdout = new EventEmitter(); child.stderr = new EventEmitter();
      child.kill = () => { setTimeout(() => child.emit('close', 143), 1); return true; };
      queueMicrotask(() => child.emit('spawn'));
      return child as unknown as ChildProcess;
    },
    rssBytes: () => null,
    prExists: () => true,
    openDraftPr: () => prUrl,
  };
}

test('T3 real driver: a goal-timeout stop salvages the dirty tree to a draft PR · a supervisor stop pushes nothing', async () => {
  const repo = mkdtempSync(join(tmpdir(), 'timeout-salvage-sim-'));
  try {
    const policy = loadWorkerFleetPolicy().drivers['child-harness']!;
    const pushed: string[] = [];
    const d = createChildHarnessFleetDriver(hangingHost(pushed, 'https://github.com/o/r/pull/50003'), { afterDone: null, stopGraceMs: 1 });
    const s = await d.spawn({ goal: 'finish the lane scene', owner: 'sim', params: { repo, runtime: 'eln' } }, policy, () => {});
    await d.stop(s.ref, 'goal timeout: over 90 min');
    const e = d.end(s.ref)!;
    expect(e.state).toBe('blocked');
    expect(e.reason).toBe(`stopped: goal timeout: over 90 min · salvaged to https://github.com/o/r/pull/50003 (draft · capsule/${s.ref}) — continue there`);
    expect(pushed).toEqual([`HEAD:refs/heads/capsule/${s.ref}`]);
    expect((await d.collect(s.ref, policy, 'failed')).result).toMatchObject({ ok: false, outputPr: `${repo}#50003` });

    const pushed2: string[] = [];
    const d2 = createChildHarnessFleetDriver(hangingHost(pushed2, 'https://github.com/o/r/pull/50004'), { afterDone: null, stopGraceMs: 1 });
    const s2 = await d2.spawn({ goal: 'finish the lane scene', owner: 'sim', params: { repo, runtime: 'eln' } }, policy, () => {});
    await d2.stop(s2.ref, 'batch stopped');
    expect(d2.end(s2.ref)!.reason).toBe('stopped: batch stopped');
    expect(pushed2).toEqual([]);
    expect((await d2.collect(s2.ref, policy, 'failed')).result?.outputPr).toBeUndefined();

    const pushed3: string[] = [];
    const d3 = createChildHarnessFleetDriver(hangingHost(pushed3, 'https://github.com/o/r/pull/50005', true), { afterDone: null, stopGraceMs: 1 });
    const s3 = await d3.spawn({ goal: 'finish the lane scene', owner: 'sim', params: { repo, runtime: 'eln' } }, policy, () => {});
    await d3.stop(s3.ref, 'goal timeout: over 90 min');
    const failed = d3.end(s3.ref)!;
    expect(failed.state).toBe('blocked');
    expect(failed.reason).toContain('salvage push failed: remote rejected');
    expect(pushed3).toEqual([`HEAD:refs/heads/capsule/${s3.ref}`]);
    expect((await d3.collect(s3.ref, policy, 'failed')).result?.outputPr).toBeUndefined();
  } finally { rmSync(repo, { recursive: true, force: true }); }
});

// 출처: #42726 — worker-fleet.yaml batch fixture numbers (goal timeout shortened to 3 min for the scene)
const POLICY: FleetBatchPolicy = { capsuleRssMb: 450, testPeakMb: 3100, osReserveMb: 4096, cpuPerCapsule: 1, pollMs: 1, goalTimeoutMin: 3, refuseLocalOnHq: true };

function timeoutFleet(outputPr: Record<string, string>) {
  const stops: string[] = [];
  const live = new Map<string, { goal: string; stopped: boolean }>();
  let n = 0;
  const fleet: RunFleetBatchInput['fleet'] = {
    async spawn(req) { const id = `capsule:${++n}`; live.set(id, { goal: req.goal!, stopped: false }); return { ok: true, workerId: id, driver: 'child-harness', selection: null }; },
    async collect(id) {
      const c = live.get(id)!;
      if (!c.stopped) return { workerId: id, state: 'working', final: false, result: null, tail: null, cleanup: null };
      const pr = outputPr[c.goal];
      return { workerId: id, state: 'failed', final: true, tail: null, cleanup: { salvaged: [], removed: [id], left: [] },
        result: { ok: false, summary: `incomplete blocked · stopped: goal timeout: over 3 min${pr ? ' · salvaged to https://github.com/o/r/pull/50005 (draft · capsule/x) — continue there' : ''}`, ...(pr ? { outputPr: pr } : {}) } };
    },
    async stop(id, reason) { stops.push(reason); live.get(id)!.stopped = true; return { ok: true, detail: 'stopped' }; },
  };
  return { fleet, stops };
}

test('T4 real batch: a timed-out capsule with its salvaged PR is a result (done · CHILD_RESULT) · without a PR it stays timeout', async () => {
  const f = timeoutFleet({ slow: '/repo#50005' });
  let t = 0;
  const r = await runFleetBatch({ goals: [{ id: 'CELL-A', goal: 'slow' }, { id: 'CELL-B', goal: 'empty' }], kind: 'child-harness', fleet: f.fleet,
    host: { hostname: 'laptop', totalRamMb: 16384, freeRamMb: 16384, cpus: 16, load1: 0 }, policy: POLICY, sleep: async () => {}, now: () => (t += 60_000) });
  expect(f.stops).toEqual(['goal timeout: over 3 min', 'goal timeout: over 3 min']);
  expect(r.envelopes.map((e) => [e.id, e.state, e.outputPr ?? null])).toEqual([['CELL-A', 'done', '/repo#50005'], ['CELL-B', 'timeout', null]]);
  expect(r.envelopes[0]!.summary).toBe('over 3 min · salvaged to PR 50005 · incomplete blocked · stopped: goal timeout: over 3 min · salvaged to https://github.com/o/r/pull/50005 (draft · capsule/x) — continue there · CHILD_RESULT CELL-A pr=50005');
  expect(r.envelopes[1]!.summary).toBe('over 3 min · incomplete blocked · stopped: goal timeout: over 3 min');
  // the conductor's harvest reads the same line it reads from a finished capsule
  expect(childResultOf(r.envelopes[0]!.summary)).toEqual({ id: 'CELL-A', pr: 50005, head: null, world: null, cell: null });
  expect(childResultOf(r.envelopes[1]!.summary)).toBeNull();
});

test('large host capacity is not capped at eight', () => {
  expect(batchSlots({ hostname: 'large', totalRamMb: 131072, freeRamMb: 120000, cpus: 32, load1: 10 }, POLICY).slots).toBe(22);
});
