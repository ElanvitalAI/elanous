import { loadTscRadiusPolicy } from '../../../kit/tsc-radius/live.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TSC-SLOT-POLICY',
  title: 'Strict slots policy loads fractional reserve and optional wait',
  async run(ctx) {
    const { memReserveFrac, optionalWaitSec } = loadTscRadiusPolicy().slots;
    ctx.recorder.event('slots-policy', { memReserveFrac, optionalWaitSec });
    if (memReserveFrac !== 0.25 || optionalWaitSec !== 30) {
      return {
        ok: false,
        reason: 'slots policy values differ',
        diff: `expected memReserveFrac=0.25 optionalWaitSec=30; observed memReserveFrac=${memReserveFrac} optionalWaitSec=${optionalWaitSec}`,
      };
    }
    return { ok: true };
  },
}];
