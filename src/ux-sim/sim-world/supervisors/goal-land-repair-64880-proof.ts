import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadFleetConductorPolicy, nodeHarvest, readLedger, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { nodeShipRound } from '../../../kit/fleet-conductor/ship-round.js';
import { shipmentProof } from './goal-case-repair-c8df8fb1-19081-1-proof.js';
import type { SimWorldScenario } from '../types.js';

export async function legacyMissionProof(root: string, options: { summary?: string; status?: 'done' | 'failed'; native?: boolean } = {}) {
  const dir = join(root, 'legacy');
  mkdirSync(dir, { recursive: true });
  const now = new Date('2026-12-30T20:35:00Z');
  const at = now.toISOString();
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ pregates: {},
    goals: { CELL: { id: 'CELL', title: 'CELL', version: '0.4.24', kind: 'implement', world: 'ops', priority: 'P0', done: '', route: 'goal', why: '', status: 'placed', attempts: 0, at, triedHosts: [], batch: 'B', host: 'spot' } },
    batches: { B: { id: 'B', host: 'spot', goals: ['CELL'], at, state: 'placed', executionPath: 'mission', missionDoor: options.native === false ? 'relay' : 'native', missionId: 'M', missionVerifiedAt: at, ship: true } } }));
  const calls: string[] = [];
  const ports = { hosts: () => ['spot'], preemptible: () => true,
    readMission: () => ({ status: options.status ?? 'done', summary: options.summary ?? 'Finished work.\nCAPSULE_SHIP CELL branch=capsule/legacy' }),
    shipToHq: ({ branch }: { branch: string }) => { calls.push(branch); return { ok: true, pr: 123, head: 'abcdef1234567890' }; },
  } as unknown as ConductorPorts;
  const d = { dir, now, policy: loadFleetConductorPolicy(), ports, runId: 'sim' };
  nodeHarvest(d);
  const selected = readLedger(d).goals.CELL?.ship?.branch ?? null;
  const queued = (await nodeShipRound(d)).queued;
  nodeHarvest(d);
  const again = (await nodeShipRound(d)).queued;
  return { selected, queued, again, calls, status: readLedger(d).goals.CELL?.status };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-64880-PROOF', title: 'Legacy native mission shipments remain deliverable',
  async run(ctx) {
    const legacy = await legacyMissionProof(ctx.universeRoot);
    const modern = await shipmentProof(ctx.universeRoot);
    ctx.recorder.event('shipment.compatibility', { legacy, modern });
    if (JSON.stringify(legacy) !== JSON.stringify({ selected: 'capsule/legacy', queued: [123], again: [], calls: ['capsule/legacy'], status: 'done' }) ||
        JSON.stringify(modern) !== JSON.stringify({ selected: 'capsule/complete-branch', bounded: true, fragment: null, calls: ['capsule/complete-branch'] }))
      return { ok: false, reason: 'shipment compatibility failed', diff: JSON.stringify({ legacy, modern }) };
    return { ok: true };
  },
}];
