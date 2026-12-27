// Reuse the parent's real watchdog/trigger exercise, and independently pin both outcomes.
import { join } from 'node:path';
import { exercise } from './pulse-cut-by-trigger-says-step-rest-e1.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PULSE-CUT-BY-TRIGGER-SAYS-STEP-REST-E1-REST-E1',
  title: 'Preserve completed and cut pulse behavior',
  async run(ctx) {
    const ended = await exercise(join(ctx.universeRoot, 'ended'), false);
    const cut = await exercise(join(ctx.universeRoot, 'cut'), true);
    ctx.recorder.event('pulse-cut', { ended, cut });
    if (ended.rows.length !== 0) return { ok: false, diff: `completed pulse recorded a timeout: ${JSON.stringify(ended)}` };
    if (!ended.stop?.includes('SIGTERM')) return { ok: false, diff: `completed pulse trigger did not stop: ${JSON.stringify(ended)}` };
    if (cut.rows.length !== 1) return { ok: false, diff: `cut pulse timeout count: ${JSON.stringify(cut)}` };
    if (cut.rows[0].extra?.step !== 'synthetic-step') return { ok: false, diff: `cut pulse step: ${JSON.stringify(cut)}` };
    if (!cut.stop?.includes('SIGTERM')) return { ok: false, diff: `cut pulse trigger did not stop: ${JSON.stringify(cut)}` };
    return { ok: true };
  },
}];
