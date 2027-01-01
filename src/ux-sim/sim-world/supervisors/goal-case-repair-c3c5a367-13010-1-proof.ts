import { strict as assert } from 'node:assert';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadFleetConductorPolicy, nodeHarvest, readLedger, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-CASE-REPAIR-C3C5A367-13010-1-PROOF', title: 'Proposal verification reports its failed check',
  async run(ctx) {
    const id = 'LAND-REPAIR-45880', branch = 'fleet/proposal-45880-86e469ff43d6';
    const head = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
    const ownerHead = '86e469ff43d6e157eef116a3fe39ee4b210b5f16';
    const good = { state: 'OPEN', isDraft: true, branch, base: 'main', head, title: 'proposal', labels: [] as string[] };
    const rows = [
      { name: 'missing', summary: 'no result', view: good, reason: 'missing or mismatched child result' },
      { name: 'same-pr', summary: `CHILD_RESULT ${id} pr=45880 head=${head}`, view: good, reason: 'missing or mismatched child result' },
      { name: 'unreadable', view: null, reason: 'proposal PR #46001 unreadable' },
      { name: 'state', view: { ...good, state: 'CLOSED' }, reason: 'state expected OPEN, observed CLOSED' },
      { name: 'draft', view: { ...good, isDraft: false }, reason: 'draft expected true, observed false' },
      { name: 'branch', view: { ...good, branch: 'wrong' }, reason: 'branch expected fleet/proposal-45880-86e469ff43d6, observed wrong' },
      { name: 'base', view: { ...good, base: 'wrong' }, reason: 'base expected main or OP/owner, observed wrong' },
      { name: 'head', view: { ...good, head: 'cccccccccccccccccccccccccccccccccccccccc' }, reason: 'head expected prefix bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb, observed cccccccccccccccccccccccccccccccccccccccc' },
      { name: 'valid', view: good, reason: '' },
    ];
    for (const row of rows) {
      const dir = join(ctx.universeRoot, row.name, 'loop-agents', 'fleet-conductor'); mkdirSync(dir, { recursive: true });
      const now = new Date('2026-12-12T22:54:28Z'), at = now.toISOString();
      const goal = { id, title: 'repair', version: 'sim', kind: 'land-repair', world: 'land', priority: 'P0', route: 'goal', done: '', why: '', status: 'placed', batch: 'batch', attempts: 0, at, triedHosts: [] };
      const proposal = { pr: 45880, branch: 'OP/owner', owner: 'OP', proposal: branch, head: ownerHead };
      writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { [id]: goal }, batches: { batch: { id: 'batch', host: 'fixture', goals: [id], at, state: 'placed', account: null, proposals: { [id]: proposal }, repairHeads: { [id]: ownerHead } } }, pregates: {} }));
      const comments: number[] = [];
      const ports = { hosts: () => ['fixture'], prView: (pr: number) => pr === 45880 ? { ...good, head: ownerHead, branch: 'OP/owner' } : row.view,
        prComment: (pr: number) => { comments.push(pr); return true; },
        readBatch: () => JSON.stringify({ envelopes: [{ id, state: 'done', summary: row.summary ?? `CHILD_RESULT ${id} pr=46001 head=${head}` }] }),
      } as unknown as ConductorPorts;
      const d = { dir, now, runId: 'sim', policy: loadFleetConductorPolicy(), ports };
      nodeHarvest(d); nodeHarvest(d);
      const ledger = readLedger(d), result = ledger.goals[id]!, batch = ledger.batches.batch!;
      if (row.name === 'valid') {
        assert.equal(result.status, 'done'); assert.equal(batch.produced?.[id], 'proposal:46001:45880'); assert.deepEqual(comments, [45880]);
      } else {
        assert.equal(result.status, 'autopsy', row.name); assert.ok(result.summary?.includes(row.reason), `${row.name}: ${result.summary}`);
        assert.equal(batch.produced?.[id], undefined); assert.equal(batch.proposals?.[id]?.proposalPr, undefined); assert.deepEqual(comments, []);
        assert.ok(result.failureHistory?.some(s => s.includes(row.reason)));
      }
    }
    ctx.recorder.event('proposal-verification', { cases: 9, failedProposalsRecorded: 0, validComments: 1 });
    return { ok: true };
  },
}];