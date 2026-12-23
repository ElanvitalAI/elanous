import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadFleetConductorPolicy, nodeHarvest, nodeAutopsy, nodePlace, readLedger, type ConductorPorts, type Ledger } from '../../../kit/fleet-conductor/graph-nodes.js';
import { simWorldScenarios as landed } from '../ops/fu-recovery-aa5a00aa9f5adeafad4e-11.js';
import { world, goal, batchRow } from '../fleet/fleet-place-in-two-minutes.js';
import { contractDocumentBlock, type GoalContract } from '../../../kit/goal-contract/index.js';

const proof = { kind: 'sim', ref: 'supervisors/GOAL-CLEAR-FU-49193-PROOF', status: 'new' } as const;
const contract: GoalContract = {
  contract: 'goal-contract@1', sim: { device: 'supervisors', status: 'exists' },
  core: [{ id: 'C1', claim: 'CLEAR-FU-49193: Reproduce the finding on main and verify the fix in a test universe.', security4: 'none', proof }],
  edges: [{ id: 'E1', case: 'CLEAR-FU-49193: CLEAR-FU-49193 is placed again after its first capsule failed', expect: 'pinned', proof }],
  universe: [{ id: 'U1', universe: 'test', event: 'The fleet conductor harvests CLEAR-FU-49193 with its PR open', proof }],
};
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    ...landed[0]!,
    id: 'GOAL-CLEAR-FU-49193-PROOF',
    async run(ctx) {
      const old = await landed[0]!.run(ctx);
      if (!old.ok) return old;
      const id = 'CLEAR-FU-49193', batch = 'first', pr = 49193, head = 'a'.repeat(40);
      const dir = join(ctx.universeRoot, 'clear-fu-49193-harvest');
      mkdirSync(dir, { recursive: true });
      const now = new Date('2026-12-23T12:00:00Z');
      const ledger: Ledger = { goals: { [id]: { id, title: id, version: '0.4.25', kind: 'implement', world: 'supervisors', priority: 'P0', done: 'Open a PR', route: 'goal', why: '', status: 'placed', batch, host: 'worker', attempts: 1, at: now.toISOString(), triedHosts: [] } }, batches: { [batch]: { id: batch, host: 'worker', goals: [id], at: now.toISOString(), state: 'placed', account: null, executionPath: 'mission', missionId: 'mission-one' } }, pregates: {} };
      writeFileSync(join(dir, 'ledger.json'), JSON.stringify(ledger));
      const looked: number[] = [];
      const ports = { readMission: () => ({ status: 'done', summary: `CHILD_RESULT ${id} pr=${pr} head=${head}` }), prView: (n: number) => { looked.push(n); return { state: 'OPEN', head, isDraft: false }; } } as unknown as ConductorPorts;
      const d = { dir, now, ports, policy: loadFleetConductorPolicy(undefined, ctx.universeRoot), runId: ctx.scenarioId };
      nodeHarvest(d);
      const observed = readLedger(d);
      if (observed.batches[batch]?.state !== 'harvested' || observed.goals[id]?.pr !== pr || !looked.includes(pr))
        return { ok: false, reason: 'U1: conductor did not harvest the open PR', diff: JSON.stringify({ batch: observed.batches[batch], goal: observed.goals[id], looked }) };
      const w = world(ctx.universeRoot, 'clear-replace', { goals: [{ ...goal(id, 'placed', 'old'), version: '0.4.25', done: 'Reproduce the finding on main and verify the fix in a test universe.', goal: `CLEAR-FU-49193: Reproduce the finding on main and verify the fix in a test universe.\n\n${contractDocumentBlock(contract)}\n` }], batches: [batchRow('old', [id])], hosts: ['h1', 'h2'] });
      const dep = w.d('replace');
      dep.ports.readBatch = () => JSON.stringify({ plan: { slots: { slots: 1 } }, envelopes: [{ id, state: 'failed', summary: 'ENOSPC: no space left on device' }] });
      nodeHarvest(dep);
      nodeAutopsy(dep);
      const afterFailure = w.goals()[id];
      nodePlace(dep);
      const afterPlace = w.goals()[id];
      if (afterFailure?.status !== 'verified' || afterPlace?.status !== 'placed' || !afterPlace.batch || afterPlace.batch === 'old' || !w.seen.launched.some(x => x.endsWith(':' + id)))
        return { ok: false, reason: 'E1: failed capsule was not placed again', diff: JSON.stringify({ afterFailure, afterPlace, launched: w.seen.launched }) };
      return { ok: true };
    },
  },
];
