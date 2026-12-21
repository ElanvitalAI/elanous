import { readFileSync } from 'node:fs';
import { requireChecklistContract } from '../../../release-loop/checklist.js';
import { runSimWorlds } from '../kernel.js';
import type { SimWorldScenario } from '../scenario.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-REPAIR-48544-PROOF',
  title: 'Run the queue isolation cell through its registered graph proof',
  async run(ctx) {
    const cell = 'SIM-ISOLATION-STRIP-LAND-TRAIN-QUEUE';
    const file = new URL(`../../../../docs/goals/${cell}.contract.yaml`, import.meta.url);
    const contract = requireChecklistContract(readFileSync(file, 'utf8'));
    const ref = contract.core.find(row => row.id === 'C1')?.proof.ref;
    if (contract.sim?.device !== 'graph' || ref !== `graph/${cell}`)
      return { ok: false, diff: `Expected graph/${cell}, got ${contract.sim?.device} / ${ref}` };

    const result = await runSimWorlds({
      worldId: 'graph', only: cell, engine: 'graph', isolate: 'inline', seed: ctx.seed,
      stateRoot: ctx.universeRoot, runId: 'queue', expectBaseFile: null,
      env: { LAND_TRAIN_QUEUE: 'synthetic-queue', LAND_TRAIN_QUEUE_LOCK: 'synthetic-lock' },
    });
    const row = result.scenarios[0];
    ctx.recorder.event('repair.queue-proof', { ref, verdict: row?.verdict, diff: row?.diffFirstLine });
    return result.ok && result.scenarios.length === 1 && row?.verdict === 'pass'
      ? { ok: true } : { ok: false, diff: row?.diffFirstLine ?? `Failed to verify ${ref}` };
  },
}];
