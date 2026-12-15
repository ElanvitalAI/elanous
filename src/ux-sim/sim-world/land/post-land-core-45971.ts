// Reuse the design device's real store + mounted canvas checks for both legacy and cleared text.
import { simWorldScenarios as designScenarios } from '../design/design-layer-text-old-board.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'POST-LAND-CORE-45971',
  title: 'Legacy design board labels and explicit empty text',
  async run(ctx) {
    for (const id of ['DESIGN-LAYER-TEXT-OLD-BOARD', 'OLD-BOARD-CLEAR-TEXT']) {
      const scenario = designScenarios.find(item => item.id === id);
      if (!scenario) return { ok: false, diff: `Missing design scenario ${id}` };
      const outcome = await scenario.run(ctx);
      ctx.recorder.event('land.design-check', { id, ok: outcome.ok });
      if (!outcome.ok) return outcome;
    }
    return { ok: true };
  },
}];
