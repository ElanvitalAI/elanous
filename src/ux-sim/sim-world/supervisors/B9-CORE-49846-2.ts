import { strict as assert } from 'node:assert';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadFleetConductorPolicy, readLedger, runConductorNode, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'B9-CORE-49846-2', title: 'A negated no-PR condition cannot close work',
  async run(ctx) {
    const cases = [ ['DENIED', 'Do not close without a PR', false], ['NEVER', 'Never close without a PR', false], ['NOT_ALLOWED', 'Not allowed to close without a PR', false], ['REQUIRED', 'PR is required; may close without a PR', false], ['IMPLICIT', 'Tests pass without a PR', false], ['ALLOWED', 'May close without a PR when the tests pass', true] ] as const;
    for (const [id, done, allowed] of cases) {
      const dir = join(ctx.universeRoot, id); mkdirSync(dir, { recursive: true });
      const now = new Date('2026-12-23T00:00:00Z'), at = now.toISOString();
      const goal = { id, version: 'test', kind: 'implement', world: 'ops', priority: 'P0', title: id, done, route: 'goal', why: '', status: 'placed', batch: 'batch', attempts: 0, at, triedHosts: [] };
      writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { [id]: goal }, batches: { batch: { id: 'batch', host: 'fixture', goals: [id], at, state: 'placed', account: null } }, pregates: {} }));
      const ports = { hosts: () => ['fixture'], readBatch: () => JSON.stringify({ envelopes: [{ id, state: 'done', testedGreen: true, summary: `CHILD_RESULT ${id} pr=none test-green ${'a'.repeat(40)} 2 pass 0 fail` }] }) } as unknown as ConductorPorts;
      const d = { dir, now, runId: 'sim', policy: loadFleetConductorPolicy(), ports };
      await runConductorNode('harvest', d);
      const ledger = readLedger(d);
      assert.equal(ledger.goals[id]?.status === 'done', allowed);
      assert.equal(ledger.batches.batch?.outcomes?.[0]?.class === 'closed-with-evidence', allowed);
    }
    return { ok: true };
  },
}];
