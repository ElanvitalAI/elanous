import { mainRatchetGate, loadLandTrainPolicyFile } from '../../../land-graph/train/live.js';
import { refreshMain } from '../../../land-graph/train/main-refresh.js';
import { mainStatus, watchMainStatus } from '../../../land-graph/train/main-status.js';
import { runLandTrain } from '../../../land-graph/train/body.js';
import { parseLandTrainPolicy } from '../../../land-graph/train/plan.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HEAL-FIX-MAIN-STATUS-STALE-2612230035',
  title: 'Stale main verification releases its slot',
  async run(ctx) {
    const root = ctx.universeRoot, head = 'd173520c7fd5c89890fcf78a0e264993cf6bac98';
    const now = new Date('2026-12-23T00:10:50.679Z');
    const gate = mainRatchetGate(root, () => head, async () => [], undefined, undefined, undefined, () => now);
    let started = 0, aborted = false;
    const original = globalThis.setTimeout;
    // Fake only the outside clock: the real five-minute deadline fires immediately.
    globalThis.setTimeout = ((fn: TimerHandler, ms?: number, ...args: unknown[]) => original(fn, ms === 300000 ? 1 : ms, ...args)) as typeof setTimeout;
    try {
      const stalled = refreshMain(root, { gate, clock: () => now, ready: () => true, check: async (_h, _ms, signal) => {
        started++; signal?.addEventListener('abort', () => { aborted = true; }, { once: true });
        return new Promise<never>(() => {});
      } });
      await Bun.sleep(0);
      const car = { pr: 42, head: 'car', files: ['src/demo.ts'], changedLines: 1, priorRefusals: 0, receipt: 'GREEN' };
      const train = await runLandTrain([car], {
        now: () => +now, main: async () => head, ledger() {}, predictor: () => ({ cars: {}, paths: {} }),
        build: async () => ({ commit: 'combined', merged: [car], conflicts: [] }),
        check: async () => ({ verdict: 'green', detail: 'checked' }),
        land: async () => ({ landed: true, detail: 'landed' }),
      }, parseLandTrainPolicy(loadLandTrainPolicyFile(undefined, root)), { root });
      // Bound the observation even on unfixed main, where refreshMain never returns.
      const finished = await Promise.race([stalled.then(() => true), Bun.sleep(100).then(() => false)]);
      if (!finished || !aborted || started !== 1 || train.landed.map(c => c.pr).join(',') !== '42')
        return simWorldFailure('Verification did not expire independently of the train');
      if (!mainStatus(root, now, head).stale || !watchMainStatus(root, now, head)?.silent)
        return simWorldFailure('Unmeasured main lost its stale signal');
      await refreshMain(root, { gate, clock: () => now, ready: () => true, check: async () => { started++; return { rc: 0, out: '' }; } });
      if (Number(started) !== 2 || mainStatus(root, now, head).status !== 'green') return simWorldFailure('Expired slot was not reusable');
      ctx.recorder.event('stale.expired', { started, aborted, landed: [42], status: 'green' });
      return { ok: true };
    } finally { globalThis.setTimeout = original; }
  },
}];
