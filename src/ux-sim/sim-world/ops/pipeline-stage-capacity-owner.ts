// Reuse the supervisor scene: it populates isolated real ledgers, ticks the shipped
// capacity and council paths, and checks literal tables, decisions, and receipts.
import { simWorldScenarios as supervisorScenarios } from '../supervisors/STAGE-CAPACITY-FRONT-RED.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PIPELINE-STAGE-CAPACITY-OWNER',
  title: 'Pipeline stage capacity and TC council',
  run: (ctx) => supervisorScenarios[0]!.run(ctx),
}];
