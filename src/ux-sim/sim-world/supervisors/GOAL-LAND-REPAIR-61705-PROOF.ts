import { simWorldScenarios as incident } from './heal-fix-organ-tick-stale-2612282150.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-61705-PROOF',
  title: 'Both stale council replays complete',
  async run(ctx) {
    let completed = 0;
    const recorder = Object.create(ctx.recorder) as typeof ctx.recorder;
    recorder.event = (kind, data) => {
      if (kind === 'watch-3') completed++;
      ctx.recorder.event(kind, data);
    };
    const result = await incident[0]!.run({ ...ctx, recorder });
    if (!result.ok) return result;
    if (completed !== 2) return simWorldFailure(`Observed ${completed} completed replays; expected 2`);
    return { ok: true };
  },
}];
