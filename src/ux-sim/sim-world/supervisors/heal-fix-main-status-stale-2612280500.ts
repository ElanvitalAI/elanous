import { utimesSync } from 'node:fs';
import { join } from 'node:path';
import { catchTick } from '../../../kit/director-catch/live.js';
import { readJson, writeJsonAtomic } from '../../../kit/homeostasis/ledger.js';
import { mainRatchetGate, loadLandTrainPolicyFile } from '../../../land-graph/train/live.js';
import { refreshMain } from '../../../land-graph/train/main-refresh.js';
import { mainStatus, watchMainStatus } from '../../../land-graph/train/main-status.js';
import { runLandTrain } from '../../../land-graph/train/body.js';
import { parseLandTrainPolicy } from '../../../land-graph/train/plan.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const HEAD = '517a7f54c14bea6cf93da30f229bfdbf387165cc';
const OLD = 'c9b46d64bcd0b5989c74a0cf9a8e42df1ec455f6';
const CHECKED = '2026-12-28T04:49:41.881Z';
const ORGANS = ['elan/organs/op/landing-audit.jsonl', 'elan/organs/op/ceo-ticks.jsonl',
  'elan/organs/pipeline-council/ticks.jsonl', 'elan/organs/capacity-council/ticks.jsonl',
  'stage-meter/last-tick.json', 'loop-agents/steward-mail/last-tick.json'];

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HEAL-FIX-MAIN-STATUS-STALE-2612280500',
  title: 'Repeated stale main wakes leave the train running and verification expires',
  async run(ctx) {
    const root = ctx.universeRoot, wakes: string[] = [];
    writeJsonAtomic(join(root, 'land-rail/main-status.json'), { status: 'green', head: OLD, checkedAt: CHECKED, failingChecks: [] });
    let time = Date.parse('2026-12-28T05:10:00Z');
    const observed = mainStatus(root, new Date(time), HEAD);
    if (!observed.stale || observed.movedGreen || observed.row?.head !== OLD || observed.row?.checkedAt !== CHECKED)
      return simWorldFailure('supplied stale main reading was not preserved');
    let active = false;
    for (let n = 0; n < 120 && wakes.filter(x => x === 'silence-watch-agent').length < 10; n++, time += 300_000) {
      const at = new Date(time);
      for (const rel of ORGANS) { writeJsonAtomic(join(root, rel), {}); utimesSync(join(root, rel), at, at); }
      writeJsonAtomic(join(root, 'loop-agents/heal/last-tick.json'), { at: at.toISOString() });
      utimesSync(join(root, 'loop-agents/heal/last-tick.json'), at, at);
      const tick = catchTick(root, time, {
        decisions: [], snapshot: { at: time, count: 0 }, hosts: () => ['left', 'right'],
        surgery: { wake: graph => { wakes.push(graph); return true; }, value: () => 'not expected', repair: cell => cell.id },
        git: args => ({ status: 0, stderr: '', stdout: args[0] === 'rev-parse' ? HEAD : '25' }),
        door: () => ({ rc: 0, out: '' }),
      });
      active = tick.result.active.includes('Main status stale:main');
    }
    const count = wakes.filter(x => x === 'silence-watch-agent').length;
    if (count !== 10 || !active) return simWorldFailure(JSON.stringify({ count, active }), 'ten repeated wakeups must retain the stale signal');
    const now = new Date(time), gate = mainRatchetGate(root, () => HEAD, async () => [], undefined, undefined, undefined, () => now);
    // Counterfactual: the clock withholds the deadline during observation. The external
    // verifier is released only after the assertion, to clean up its lock and timer.
    const noDeadlineRoot = join(root, 'without-deadline');
    writeJsonAtomic(join(noDeadlineRoot, 'land-rail/main-status.json'), { status: 'green', head: OLD, checkedAt: CHECKED, failingChecks: [] });
    const noDeadlineGate = mainRatchetGate(noDeadlineRoot, () => HEAD, async () => [], undefined, undefined, undefined, () => now);
    const clock = globalThis.setTimeout;
    let release!: (result: { rc: number; out: string }) => void, pinned = true, counterStarted = 0;
    globalThis.setTimeout = ((fn: TimerHandler, ms?: number, ...args: unknown[]) => clock(fn, ms === 300000 ? 60000 : ms, ...args)) as typeof setTimeout;
    try {
      const held = refreshMain(noDeadlineRoot, { gate: noDeadlineGate, clock: () => now, ready: () => true, check: async () => {
        counterStarted++; return new Promise<{ rc: number; out: string }>(resolve => { release = resolve; });
      } }).then(() => { pinned = false; });
      await Bun.sleep(10);
      const other = { pr: 43, head: 'other-car', files: ['src/demo.ts'], changedLines: 1, priorRefusals: 0, receipt: 'GREEN' };
      const continued = await runLandTrain([other], {
        now: () => +now, main: async () => HEAD, ledger() {}, predictor: () => ({ cars: {}, paths: {} }),
        build: async () => ({ commit: 'combined', merged: [other], conflicts: [] }),
        check: async () => ({ verdict: 'green', detail: 'checked' }),
        land: async () => ({ landed: true, detail: 'landed' }),
      }, parseLandTrainPolicy(loadLandTrainPolicyFile(undefined, noDeadlineRoot)), { root: noDeadlineRoot });
      await Bun.sleep(30);
      const withoutDeadline = pinned && counterStarted === 1 && continued.landed.map(c => c.pr).join(',') === '43';
      release?.({ rc: 0, out: '' });
      await held;
      if (!withoutDeadline) return simWorldFailure('without deadline the verification must remain pinned while PR 43 lands');
    } finally { globalThis.setTimeout = clock; }
    let started = 0, aborted = false;
    const original = globalThis.setTimeout;
    globalThis.setTimeout = ((fn: TimerHandler, ms?: number, ...args: unknown[]) => original(fn, ms === 300000 ? 500 : ms, ...args)) as typeof setTimeout;
    try {
      const stalled = refreshMain(root, { gate, clock: () => now, ready: () => true, check: async (_head, _ms, signal) => {
        started++; signal?.addEventListener('abort', () => { aborted = true; }, { once: true });
        return new Promise<never>(() => {});
      } });
      await Bun.sleep(0);
      const car = { pr: 42, head: 'car', files: ['src/demo.ts'], changedLines: 1, priorRefusals: 0, receipt: 'GREEN' };
      const train = await runLandTrain([car], {
        now: () => +now, main: async () => HEAD, ledger() {}, predictor: () => ({ cars: {}, paths: {} }),
        build: async () => ({ commit: 'combined', merged: [car], conflicts: [] }),
        check: async () => ({ verdict: 'green', detail: 'checked' }),
        land: async () => ({ landed: true, detail: 'landed' }),
      }, parseLandTrainPolicy(loadLandTrainPolicyFile(undefined, root)), { root });
      if (aborted || started !== 1 || train.landed.map(c => c.pr).join(',') !== '42')
        return simWorldFailure('unrelated train did not land during the held verification');
      const finished = await Promise.race([stalled.then(() => true), Bun.sleep(1000).then(() => false)]);
      if (!finished || !aborted || started !== 1 || train.landed.map(c => c.pr).join(',') !== '42')
        return simWorldFailure(JSON.stringify({ finished, aborted, started, landed: train.landed.map(c => c.pr) }), 'verification must expire while unrelated train lands');
      if (!mainStatus(root, now, HEAD).stale || !watchMainStatus(root, now, HEAD)?.silent)
        return simWorldFailure('unmeasured verification must retain stale diagnostic');
      await refreshMain(root, { gate, clock: () => now, ready: () => true, check: async () => { started++; return { rc: 0, out: '' }; } });
      if (Number(started) !== 2 || mainStatus(root, now, HEAD).status !== 'green') return simWorldFailure('verification slot did not automatically reopen');
      const recorded = readJson<{ episodes: Record<string, { evidence: string }> }>(join(root, 'loop-agents/fed-auditor/catch/heal.json'));
      if (!recorded?.episodes['Main status stale:main']?.evidence.includes(CHECKED)) return simWorldFailure('WATCH did not retain stale evidence');
      writeJsonAtomic(join(root, 'land-rail/main-status.json'), { status: 'green', head: OLD, checkedAt: CHECKED, failingChecks: [] });
      const future = new Date('2026-12-28T04:48:00.000Z');
      if (mainStatus(root, future, HEAD).movedGreen || !watchMainStatus(root, future, HEAD)?.silent)
        return simWorldFailure('future-dated GREEN suppressed stale diagnostic');
      ctx.recorder.event('stale.replay', { wakes: count, landed: [42], aborted, started, status: 'green' });
      ctx.recorder.event('simkit.metric', { tasks: 2, completed: 2, hints: 0, calls: count + 2, costUsd: 0, timeMs: 1 });
      return { ok: true };
    } finally { globalThis.setTimeout = original; }
  },
}];
