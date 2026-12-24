// Independently checked hand-question counts from the seeded fixture: seeds 1–5 have
// 28, 29, 28, 30, 31 hand questions; 10–14 have 30, 29, 26, 28, 28.
// Four lands give the literal questions-per-land values below (rounded to one decimal).
import { join } from 'node:path';
import { simWorldScenarios as retroScenes } from '../supervisors/qa-retro.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-POST-LAND-CORE-54058-PROOF',
  title: 'QA retro KPI checks out-of-range seeds',
  async run(ctx) {
    const scene = retroScenes.find(s => s.id === 'QA-RETRO-60');
    if (!scene) return simWorldFailure('QA-RETRO-60 is not registered');
    for (const [start, expected] of [
      [1, [7, 7.3, 7, 7.5, 7.8]],
      [10, [7.5, 7.3, 6.5, 7, 7]],
    ] as const) {
      const observed: Array<{ seed: number; kpi: unknown }> = [];
      const result = await scene.run({ ...ctx, seed: start, universeRoot: join(ctx.universeRoot, `batch-${start}`),
        recorder: { ...ctx.recorder, event(kind, data) {
          ctx.recorder.event(kind, data);
          if (kind === 'sup:qa-retro-60') observed.push(data as { seed: number; kpi: unknown });
        } },
      });
      if (!result.ok) return result;
      for (let i = 0; i < expected.length; i++) {
        if (observed[i]?.seed !== start + i || observed[i]?.kpi !== expected[i])
          return simWorldFailure(`seed ${start + i}: expected KPI ${expected[i]}, observed ${JSON.stringify(observed[i])}`, 'kpi');
      }
      if (observed.length !== expected.length) return simWorldFailure(`expected ${expected.length} KPI events, observed ${observed.length}`, 'kpi');
    }
    return { ok: true };
  },
}];
