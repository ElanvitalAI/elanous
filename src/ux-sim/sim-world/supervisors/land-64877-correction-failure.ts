import { readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';
import { runSimWorlds } from '../kernel.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

// The fault stands in for an outside actor removing the active SimKit graph state.
export async function correctionReceipt(parent: string, removeState = false) {
  try {
    const result = await runSimKit({
      ref: 'browser/BROWSER-DEMO-TO-RECIPE-CORRECTION-DIFF', seeds: [1],
      engine: 'graph', isolate: 'inline', parent, sourceHead: null,
      isolationDeps: { lockParent: parent, portFree: async () => true },
      ...(removeState ? { runWorlds: async (options: Parameters<typeof runSimWorlds>[0]) => {
        const summary = await runSimWorlds(options);
        const directory = join(parent, '.graph-runs', 'graph-runs', 'simkit-run');
        const states = readdirSync(directory).filter(name => name.endsWith('.json'));
        if (states.length !== 1) throw new Error(`expected one active state, found ${states.length}`);
        rmSync(join(directory, states[0]!));
        return summary;
      } } : {}),
    });
    const { receipt, graphStatus } = result;
    if (graphStatus !== 'done' || receipt.verdict !== 'green' || receipt.why.length !== 0
      || receipt.scenes.join() !== 'BROWSER-DEMO-TO-RECIPE-CORRECTION-DIFF'
      || receipt.runs.length !== 1 || receipt.runs[0]?.ok !== true)
      return simWorldFailure(JSON.stringify({ graphStatus, receipt }), 'correction receipt was not green');
    return { ok: true as const };
  } catch (error) {
    return simWorldFailure(String(error), 'correction receipt failed');
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LAND-64877-CORRECTION-FAILURE',
  title: 'Correction run-state removal turns the proof red',
  async run(ctx) {
    return correctionReceipt(join(ctx.universeRoot, 'correction-receipt'));
  },
}, {
  id: 'LAND-REPAIR-64877-C2',
  title: 'Correction run-state removal turns the proof red',
  async run(ctx) {
    return correctionReceipt(join(ctx.universeRoot, 'correction-receipt'));
  },
}];
