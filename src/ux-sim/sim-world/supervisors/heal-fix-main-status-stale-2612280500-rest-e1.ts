import { join } from 'node:path';
import { writeJsonAtomic } from '../../../kit/homeostasis/ledger.js';
import { runLandTrain } from '../../../land-graph/train/body.js';
import { loadLandTrainPolicyFile, mainRatchetGate } from '../../../land-graph/train/live.js';
import { refreshMain } from '../../../land-graph/train/main-refresh.js';
import { mainStatus } from '../../../land-graph/train/main-status.js';
import { parseLandTrainPolicy } from '../../../land-graph/train/plan.js';
import { simWorldScenarios as prior } from './heal-fix-main-status-stale-2612280500.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const HEAD = '517a7f54c14bea6cf93da30f229bfdbf387165cc';
const OLD = 'c9b46d64bcd0b5989c74a0cf9a8e42df1ec455f6';
const CHECKED = '2026-12-28T04:49:41.881Z';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HEAL-FIX-MAIN-STATUS-STALE-2612280500-REST-E1',
  title: 'A held main verification does not stop another train',
  async run(ctx) {
    // Exercise the previously delivered deadline, wakeup, stale diagnostics and retry contract as well.
    const previous = await prior[0]!.run(ctx);
    if (!previous.ok) return previous;
    const root = join(ctx.universeRoot, 'rest-e1');
    const now = new Date('2026-12-28T05:10:00.000Z');
    writeJsonAtomic(join(root, 'land-rail/main-status.json'), { status: 'green', head: OLD, checkedAt: CHECKED, failingChecks: [] });
    const gate = mainRatchetGate(root, () => HEAD, async () => [], undefined, undefined, undefined, () => now);
    const clock = globalThis.setTimeout;
    let suppressed = 0, started = 0, settled = false;
    let release: ((result: { rc: number; out: string }) => void) | undefined;
    // Fake only the deadline clock: do not schedule the deadline callback at all.
    globalThis.setTimeout = ((fn: TimerHandler, ms?: number, ...args: unknown[]) => {
      if (ms === 300000) { suppressed++; return clock(() => {}, ms); }
      return clock(fn, ms, ...args);
    }) as typeof setTimeout;
    let held: Promise<void> | undefined;
    try {
      held = refreshMain(root, { gate, clock: () => now, ready: () => true, check: async () => {
        started++;
        return new Promise<{ rc: number; out: string }>(resolve => { release = resolve; });
      } }).then(() => { settled = true; });
      await Bun.sleep(20);
      // A second caller must not start a second verification while the first owns the lock.
      await refreshMain(root, { gate, clock: () => now, ready: () => true, check: async () => {
        started++; return { rc: 0, out: '' };
      } });
      const other = { pr: 43, head: 'other-car', files: ['src/demo.ts'], changedLines: 1, priorRefusals: 0, receipt: 'GREEN' };
      const train = await runLandTrain([other], {
        now: () => +now, main: async () => HEAD, ledger() {}, predictor: () => ({ cars: {}, paths: {} }),
        build: async () => ({ commit: 'combined', merged: [other], conflicts: [] }),
        check: async () => ({ verdict: 'green', detail: 'checked' }),
        land: async () => ({ landed: true, detail: 'landed' }),
      }, parseLandTrainPolicy(loadLandTrainPolicyFile(undefined, root)), { root });
      if (suppressed !== 1 || started !== 1 || settled) return simWorldFailure('without the deadline the verification must remain pinned exactly once');
      if (train.landed.map(car => car.pr).join(',') !== '43') return simWorldFailure('the unrelated train must land PR 43 while verification is pinned');
      const status = mainStatus(root, now, HEAD);
      if (!status.stale || status.row?.head !== OLD || status.row?.checkedAt !== CHECKED)
        return simWorldFailure('the stale main reading must remain pinned to its original head and time');
      ctx.recorder.event('rest-e1', { deadlineCallbacksScheduled: 0, verificationStarts: started, settled, landed: [43], stale: status.stale });
      ctx.recorder.event('simkit.metric', { tasks: 2, completed: 1, hints: 0, calls: 2, costUsd: 0, timeMs: 20 });
      return { ok: true };
    } finally {
      release?.({ rc: 0, out: '' });
      if (held) await held;
      globalThis.setTimeout = clock;
    }
  },
}];
