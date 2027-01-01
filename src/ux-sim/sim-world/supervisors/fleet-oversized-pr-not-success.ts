import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadFleetConductorPolicy, nodeHarvest, readLedger, type ConductorPorts, type Ledger } from '../../../kit/fleet-conductor/graph-nodes.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FLEET-OVERSIZED-PR-NOT-SUCCESS', title: 'An oversized harvested PR is a failure, not a landing or success',
  async run(ctx) {
    const dir = join(ctx.universeRoot, 'fleet-conductor'); mkdirSync(dir, { recursive: true });
    const now = new Date('2026-12-07T01:00:00Z'), at = now.toISOString(), policy = loadFleetConductorPolicy();
    const head = 'abcdef1234567890abcdef1234567890abcdef12';
    const goals: Ledger['goals'] = {}, batches: Ledger['batches'] = {};
    for (const id of ['BIG', 'AT-CAP']) {
      goals[id] = { id, kind: 'implement', title: id, version: 'test', world: 'ops', priority: 'P0', done: '', route: 'goal', why: '', status: 'placed', batch: id, host: id, attempts: 0, at, triedHosts: [] };
      batches[id] = { id, at, host: id, executionPath: 'mission', state: 'placed', goals: [id], account: null };
    }
    const ports = {
      hosts: () => ['BIG', 'AT-CAP'],
      readMission: (_host: string, id: string) => ({ status: 'done', summary: `CHILD_RESULT ${id} pr=${id === 'BIG' ? 41 : 42} head=${head}` }),
      prView: (pr: number) => ({ state: 'OPEN', isDraft: true, head, branch: `b${pr}`, changedFiles: policy.foreignPr.fileCap + (pr === 41 ? 1 : 0) }),
      repairFacts: () => ({ files: Array.from({ length: policy.foreignPr.fileCap + 1 }, (_, i) => `f${i}`), conflict: false }),
    } as unknown as ConductorPorts;
    const d = { dir, now, policy, runId: 'sim', ports };
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals, batches, pregates: {} }));
    assert.deepEqual(nodeHarvest(d).queued, [42]);
    const ledger = readLedger(d), big = ledger.batches.BIG?.outcomes?.[0];
    assert.equal(ledger.goals.BIG?.status, 'autopsy');
    assert.equal(ledger.pregates['41'], undefined);
    assert.equal(big?.class, 'agent-fail'); assert.equal(big?.failureClass, 'oversized-pr'); assert.match(big?.reason ?? '', /oversized-pr/);
    assert.equal(ledger.recentOutcomes?.find(r => r.id === 'BIG')?.ok, false);
    assert.equal(ledger.recentOutcomes?.find(r => r.id === 'AT-CAP')?.ok, true);
    assert.equal(ledger.batches['AT-CAP']?.outcomes?.[0]?.class, 'pr');
    return { ok: true };
  },
}];
