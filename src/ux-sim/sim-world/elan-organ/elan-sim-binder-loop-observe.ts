// The train-manager control scene exercises the real supervisor and landing ledger binder.
import { join } from 'node:path';
import { runElanSimFile } from '../../elan-sim/run.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELAN-SIM-BINDER-LOOP-OBSERVE',
  title: 'Train manager evaluates six landings without conflicts',
  async run(ctx) {
    const file = join(import.meta.dir, '../../elan-sim/scenes/train-manager/TM-LANDS-6-CONTROL-KPI-OK-1213.yaml');
    const result = await runElanSimFile(file, 'train-manager', { universeRoot: ctx.universeRoot });
    const receipt = result.receipt;
    ctx.recorder.event('train-manager-control', { receipt });
    if (receipt?.verdict !== 'pass' || receipt.kind !== 'train-manager.observe' || receipt.ticks.length !== 1 ||
        receipt.ticks[0]?.kpi.name !== 'hot_file_churn_refusals' || receipt.ticks[0]?.kpi.value !== 0 ||
        receipt.ticks[0]?.kpi.ok !== true || receipt.ticks[0]?.actions.length !== 0)
      return simWorldFailure(JSON.stringify(result), 'Expected an evaluated control tick with no conflicts or actions');
    return { ok: true };
  },
}];
