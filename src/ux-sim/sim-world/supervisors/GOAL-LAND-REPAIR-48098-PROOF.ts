// GOAL-LAND-REPAIR-48098-PROOF — the landing contract scene of PR #48098 (TC-SUBKPI-MISJUDGE-DSP): the coordinator tick record says
// kpiOk = its measured flow line, so TC's sub watch files no misjudge on DSP. Runs the cell scene itself (one proof · no copy).
import { simWorldScenarios as cell } from './TC-SUBKPI-MISJUDGE-DSP.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-48098-PROOF',
  title: 'PR #48098: a met flow line is the tick kpiOk — no DSP misjudge (runs TC-SUBKPI-MISJUDGE-DSP)',
  run: ctx => cell[0]!.run(ctx),
}];
