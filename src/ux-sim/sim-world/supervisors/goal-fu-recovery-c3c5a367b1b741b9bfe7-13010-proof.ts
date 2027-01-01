import { strict as assert } from 'node:assert';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadFleetConductorPolicy, nodeHarvest, readLedger, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { failures } from '../../../kit/failure-inbox/index.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-RECOVERY-C3C5A367B1B741B9BFE7-13010-PROOF',
  title: 'An unverifiable proposal is reported rather than accepted',
  async run(ctx) {
    const dir = join(ctx.universeRoot, 'loop-agents', 'fleet-conductor');
    mkdirSync(dir, { recursive: true });
    const id = 'LAND-REPAIR-45880', now = new Date('2026-12-12T22:54:28Z'), at = now.toISOString();
    const ownerHead = '86e469ff43d6e157eef116a3fe39ee4b210b5f16';
    const head = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
    const goal = { id, title: 'repair', version: 'sim', kind: 'land-repair', world: 'land', priority: 'P0', route: 'goal', done: '', why: '', status: 'placed', batch: 'batch', attempts: 0, at, triedHosts: [] };
    const proposal = { pr: 45880, branch: 'OP/owner', owner: 'OP', proposal: 'fleet/proposal-45880-86e469ff43d6', head: ownerHead };
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { [id]: goal }, batches: { batch: { id: 'batch', host: 'fixture', goals: [id], at, state: 'placed', account: null, proposals: { [id]: proposal }, repairHeads: { [id]: ownerHead } } }, pregates: {} }));
    const comments: number[] = [];
    const ports = {
      hosts: () => ['fixture'],
      prView: (pr: number) => pr === 45880
        ? { state: 'OPEN', isDraft: true, branch: 'OP/owner', base: 'main', head: ownerHead, title: 'owner', labels: [] }
        : { state: 'CLOSED', isDraft: true, branch: 'fleet/proposal-45880-86e469ff43d6', base: 'main', head, title: 'proposal', labels: [] },
      prComment: (pr: number) => { comments.push(pr); return true; },
      readBatch: () => JSON.stringify({ envelopes: [{ id, state: 'done', summary: `CHILD_RESULT ${id} pr=46001 head=${head}` }] }),
    } as unknown as ConductorPorts;
    const d = { dir, now, runId: 'sim', policy: loadFleetConductorPolicy(), ports };
    nodeHarvest(d);
    nodeHarvest(d);
    const ledger = readLedger(d), result = ledger.goals[id]!, batch = ledger.batches.batch!;
    assert.equal(result.status, 'autopsy');
    assert.ok(result.summary?.includes('state expected OPEN, observed CLOSED'), result.summary);
    assert.ok(result.failureHistory?.some(s => s.includes('state expected OPEN, observed CLOSED')));
    assert.equal(batch.produced?.[id], undefined);
    assert.equal(batch.proposals?.[id]?.proposalPr, undefined);
    assert.deepEqual(comments, []);
    assert.deepEqual(failures(ctx.universeRoot).filter(row => row.ref === 'fleet:outcome').map(row => ({ line: row.line, count: row.count })), [
      { line: 'CHILD_RESULT LAND-REPAIR-45880 pr=46001 head=bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', count: 1 },
    ]);
    ctx.recorder.event('proposal.refused', { status: result.status, reason: 'state expected OPEN, observed CLOSED', ownerComments: comments.length });
    return { ok: true };
  },
}];
