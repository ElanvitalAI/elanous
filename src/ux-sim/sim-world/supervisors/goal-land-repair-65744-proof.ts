// #65744: the DSP dispatch control and conductor placement result must coexist.
// This scene enters through the existing conductor read node and DSP tick, not git state.
import { join } from 'node:path';
import { dspKpi } from './dsp-kpi-pickable-honest.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-65744-PROOF',
  title: 'DSP dispatch demand and placement result remain distinct',
  async run(ctx) {
    // source: #65744 — phase targets above and below the observed 1.5 goals/hand.
    const red = await dspKpi(join(ctx.universeRoot, 'red'), 7);
    const green = await dspKpi(join(ctx.universeRoot, 'green'), 1);
    const unknown = await dspKpi(join(ctx.universeRoot, 'unknown'), null, true);
    const checks = [
      red.report.kpi === 2 && red.report.kpiOk === false,
      red.observed.placementSuccess === 1.5 && red.observed.phaseTarget === 7 && red.observed.verdict === 'red',
      red.events.filter(e => e.row === 'wake').length === 2,
      green.report.kpi === 2 && green.observed.placementSuccess === 1.5 && green.observed.verdict === 'green',
      unknown.report.kpi === 2 && unknown.observed.placementSuccess === null && unknown.observed.verdict === 'UNMEASURED',
      unknown.report.kpiLine.includes('fleet conductor candidates.json unread'),
    ];
    if (checks.some(check => !check)) return { ok: false, reason: 'DSP control and placement result diverged', diff: JSON.stringify({ checks, red, green, unknown }) };
    return { ok: true };
  },
}];
