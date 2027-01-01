import { simWorldScenarios as original } from './GOAL-SMART-MERGE-SUCCESS-5PCT-PROOF.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FU-MAIN-E69146533F837AE7C60B-REST-OPEN',
  title: 'Smart merge retains both intents or safely routes failures to repair',
  async run(ctx) {
    const seen: string[] = [];
    const recorder = ctx.recorder;
    const result = await original[0]!.run({
      ...ctx,
      recorder: { ...recorder, event(name, data) { seen.push(name); recorder.event(name, data); } },
    });
    if (!result.ok) return result;
    if (seen.join(',') !== 'resolve,known-red,unresolved,unmeasured,security') {
      return { ok: false, reason: 'smart-merge-paths-missing', diff: JSON.stringify(seen) };
    }
    return { ok: true };
  },
}];
