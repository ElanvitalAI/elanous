import { simWorldScenarios as qualityScenes } from '../fleet/quality-board-in-weave.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-61545-PROOF',
  title: 'Quality trends and canvas diagnostics work together',
  async run(ctx) {
    const seen = new Set<string>();
    const recorder = Object.create(ctx.recorder) as typeof ctx.recorder;
    recorder.event = (kind, data) => { seen.add(kind); ctx.recorder.event(kind, data); };
    const result = await qualityScenes[0]!.run({ ...ctx, recorder, scenarioId: 'QUALITY-BOARD-IN-WEAVE' });
    if (!result.ok) return result;
    if (!seen.has('quality.board.canvas') || !seen.has('canvas.failed-step-diagnostic')) {
      return simWorldFailure('Both quality and historical diagnostics must run', 'missing-quality-path');
    }
    return { ok: true };
  },
}];
