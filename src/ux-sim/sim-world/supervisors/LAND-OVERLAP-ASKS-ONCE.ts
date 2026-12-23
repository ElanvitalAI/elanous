import { CASE_NAMES, redOf } from '../land/land-overlap-asks-once.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

// The one-hour post-installation observation is live evidence, not part of this synthetic run.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LAND-OVERLAP-ASKS-ONCE',
  title: 'The train asks each pair once and handles unanswered and changed-head questions',
  async run(ctx) {
    for (const name of CASE_NAMES) {
      const red = await redOf(name);
      ctx.recorder.event('overlap-case', { name, red });
      if (red !== null) return simWorldFailure(`${name}: ${red}`);
    }
    return { ok: true };
  },
}];
