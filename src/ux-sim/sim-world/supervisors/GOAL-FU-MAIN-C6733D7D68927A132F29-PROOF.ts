// Exercise the real inventory triage and check its persisted result against independent literals.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { simWorldScenarios as inventory } from '../ops/pr-inventory-kpi.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-C6733D7D68927A132F29-PROOF',
  title: 'Inventory triage delivers breach and missing prescriptions',
  async run(ctx) {
    const outcome = await inventory[0]!.run(ctx);
    if (!outcome.ok) return simWorldFailure(outcome.diff);
    const report = JSON.parse(readFileSync(join(ctx.universeRoot, 'run', 'land-graph', 'pr-triage.json'), 'utf8'));
    const observed = [report.phase, report.inventory.open_pr_inventory, report.inventory.draft_stale_24h, report.kpi.open_prs];
    ctx.recorder.event('inventory-proof:run', { observed });
    if (JSON.stringify(observed) !== JSON.stringify(['run', 2, 1, 2]))
      return simWorldFailure(`run inventory ${JSON.stringify(observed)} != ["run",2,1,2]`);
    return { ok: true };
  },
}];
