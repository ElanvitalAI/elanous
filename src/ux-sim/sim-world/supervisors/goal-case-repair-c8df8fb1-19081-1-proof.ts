import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { loadFleetConductorPolicy, nodeHarvest, readLedger, registerManualShipBatch, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { nodeShipRound } from '../../../kit/fleet-conductor/ship-round.js';
import { shipBranchOf } from '../../../kit/fleet-conductor/index.js';
import { keepBothEnds } from '../../../worker/last-answer.js';
import type { SimWorldScenario } from '../types.js';

export async function shipmentProof(root: string) {
  const dir = mkdtempSync(join(root, 'complete-ship-'));
  try {
    const policy = loadFleetConductorPolicy();
    const prefix = 'CAPSULE_SHIP old branch=fleet/';
    // source: src/worker/last-answer.ts — the ledger keeps 600 characters at each end.
    const summary = prefix + 'a'.repeat(600 - prefix.length) + 'remaining\n' + 'x'.repeat(1300) + '\nCAPSULE_SHIP goal branch=capsule/complete-branch head=abcdef1234567890';
    const calls: string[] = [];
    const ports = { hosts: () => ['spot'], preemptible: () => true,
      readBatch: () => JSON.stringify({ plan: { slots: { slots: 1 } }, envelopes: [{ id: 'goal', state: 'done', summary }] }),
      shipToHq: ({ branch }: { branch: string }) => { calls.push(branch); return { ok: true, pr: 123, head: 'abcdef1234567890' }; },
    } as unknown as ConductorPorts;
    const d = { dir, now: new Date('2026-12-11T09:00:00Z'), policy, ports, runId: 'sim' };
    registerManualShipBatch(d, { id: 'manual', host: 'spot', env: policy.ship.env, goals: [{ id: 'goal', title: 'goal' }] });
    nodeHarvest(d);
    const goal = readLedger(d).goals.goal!;
    const selected = goal.ship?.branch;
    // source: src/worker/last-answer.ts — two 600-character ends plus the three-character separator.
    const bounded = goal.summary?.length === 1203 && goal.summary.includes('\n…\n') && goal.summary.endsWith('CAPSULE_SHIP goal branch=capsule/complete-branch head=abcdef1234567890');
    const fragment = shipBranchOf(keepBothEnds(prefix + 'a'.repeat(600 - prefix.length) + 'tail\n' + 'x'.repeat(1400)), policy);
    await nodeShipRound(d);
    nodeHarvest(d);
    await nodeShipRound(d);
    return { selected, bounded, fragment, calls };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-CASE-REPAIR-C8DF8FB1-19081-1-PROOF',
  title: 'Harvest only complete shipment receipts',
  async run(ctx) {
    const result = await shipmentProof(ctx.universeRoot);
    ctx.recorder.event('shipment.receipt', result);
    if (result.selected !== 'capsule/complete-branch' || !result.bounded || result.fragment !== null || JSON.stringify(result.calls) !== JSON.stringify(['capsule/complete-branch']))
      return { ok: false, reason: `complete shipment receipt: ${JSON.stringify(result)}`, diff: `complete shipment receipt: ${JSON.stringify(result)}` };
    return { ok: true };
  },
}];
