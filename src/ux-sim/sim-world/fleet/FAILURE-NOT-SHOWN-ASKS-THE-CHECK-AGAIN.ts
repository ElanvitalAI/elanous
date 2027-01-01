import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadFleetConductorPolicy, nodeAutopsy, type ConductorDeps, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import type { SimWorldScenario } from '../types.js';

const ID = 'FAILURE-NOT-SHOWN-ASKS-THE-CHECK-AGAIN';
const head = 'a'.repeat(40);

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: ID,
  title: 'A missing failure is checked again before a heavier repair',
  async run(ctx) {
    const dir = join(ctx.universeRoot, 'loop-agents', 'fleet-conductor');
    mkdirSync(dir, { recursive: true });
    const file = join(dir, 'ledger.json');
    const id = 'LAND-REPAIR-42';
    const at = '2026-12-28T14:10:00.000Z';
    writeFileSync(file, JSON.stringify({
      goals: { [id]: { id, version: '0.4.6', kind: 'repair', world: 'ops', priority: 'P0', title: id, done: '', route: 'goal', why: '', status: 'autopsy', attempts: 1, at, triedHosts: [], goal: 'Repair the red check', host: 'server-a', batch: 'b', repairHead: head,
        summary: `FAILURE_NOT_SHOWN head=${head} tests=190 passed=190 failed=0` } },
      batches: { b: { id: 'b', host: 'server-a', goals: [id], at, state: 'harvested', account: null, executionPath: 'subagent', gatewayRepair: { pr: 42, branch: 'repair', head }, repairHeads: { [id]: 'b'.repeat(40) }, produced: { [id]: `head:42:${head}` } } },
      pregates: { '42': { pr: 42, head, state: 'queued', host: 'server-a', tried: ['server-a'], requeues: 0, at, cell: null, world: null, version: '0.4.6' } },
    }));
    const ports = { prView: () => ({ state: 'OPEN', head }), hosts: () => ['server-a', 'server-b'] } as unknown as ConductorPorts;
    const d = { now: new Date(at), dir, ledgerFile: file, runId: ID, policy: loadFleetConductorPolicy(), ports } as ConductorDeps;
    nodeAutopsy(d);
    const ledger = JSON.parse(readFileSync(file, 'utf8'));
    assert.equal(ledger.goals[id].status, 'autopsy', 'the repair waits without taking a body');
    assert.deepEqual(ledger.goals[id].repairCheck, { pr: 42, head });
    assert.equal(ledger.pregates['42'].state, 'queued', 'same head is checked again');
    assert.equal(ledger.pregates['42'].head, head);
    assert.ok(ledger.pregates['42'].tried.includes('server-a'), 'the original server is excluded');
    return { ok: true };
  },
}];
