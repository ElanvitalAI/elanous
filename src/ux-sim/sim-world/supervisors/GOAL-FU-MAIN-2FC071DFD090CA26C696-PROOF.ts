import { simWorldScenarios as elastic } from './stage-elastic.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-2FC071DFD090CA26C696-PROOF',
  title: 'Seven reclaimed workers refill after pressure at the real guardian entry point',
  async run(ctx) {
    const scene = elastic.find(row => row.id === 'M4-ELASTIC-SPOT-RECLAIM');
    if (!scene) return simWorldFailure('missing reclaim scene', 'missing reclaim scene');
    let observed: any = null;
    const recorder = { ...ctx.recorder, event(name: string, data?: Readonly<Record<string, unknown>>) {
      ctx.recorder.event(name, data);
      if (name === 'stage-elastic.reclaim') observed = data;
    } };
    const result = await scene.run({ ...ctx, recorder });
    if (!result.ok) return result;
    const actual = observed && {
      before: observed.before.length, gone: observed.gone.length,
      afterWatchLaunches: observed.afterWatchLaunches, after: observed.after.length,
      nextLaunches: observed.nextLaunches,
      ready: observed.after.filter((worker: { ready: string }) => worker.ready === 'ready').length,
      newHosts: observed.after.filter((worker: { host: string }) => !observed.before.includes(worker.host)).length,
    };
    const expected = { before: 7, gone: 7, afterWatchLaunches: 0, after: 7, nextLaunches: 7, ready: 7, newHosts: 7 };
    ctx.recorder.event('proof.reclaim', { actual, expected });
    return JSON.stringify(actual) === JSON.stringify(expected)
      ? { ok: true } : simWorldFailure('reclaim evidence mismatch', JSON.stringify({ actual, expected }));
  },
}];
