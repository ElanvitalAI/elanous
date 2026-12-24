import { strict as assert } from 'node:assert';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadFleetConductorPolicy, nodeHarvest, readLedger, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { BIG_GOAL, noHqBatchResult, splitWorld } from '../worker/fleet-decompose.js';
import { runGoalDecompose } from '../../../worker/fleet-decompose-graph.js';
import { liveFleetDecomposePorts } from '../../../worker/fleet-decompose-live.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SPLIT-KEPT-ON-STATUS-OUTAGE', title: 'Keep split results during board outages',
  async run(ctx) {
    const worker = await noHqBatchResult(ctx.random);
    const w = splitWorld(ctx.random);
    try {
      const { register } = await liveFleetDecomposePorts({ policy: w.ports.policy, repo: w.root, eln: ['fake'],
        ledger: async () => { throw new Error('synthetic board failure'); } });
      const out = await runGoalDecompose(BIG_GOAL, { ...w.ports, register }, { root: join(ctx.universeRoot, 'graph') });
      assert.deepEqual(out.split?.map(c => c.id), ['ENT-LEDGER-UNIFY-1', 'ENT-LEDGER-UNIFY-2']);
      assert.match(out.summary, /Board ledger error: Error: synthetic board failure/);
      assert.deepEqual(w.launches, []);
    } finally { rmSync(w.root, { recursive: true, force: true }); }
    for (const mode of ['no-status', 'status-throws', 'throws', 'complete'] as const) {
      const dir = join(ctx.universeRoot, mode, 'loop-agents', 'fleet-conductor');
      mkdirSync(dir, { recursive: true });
      const at = '2026-12-22T07:00:00.000Z', parent = 'ENT-LEDGER-UNIFY';
      writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ pregates: {}, goals: { [parent]: { id: parent, title: 'parent', version: 'sim', kind: 'implement', world: 'fleet', priority: 'P0', done: 'd', route: 'goal', why: '', status: 'placed', attempts: 1, at, triedHosts: [], goal: 'Do it.', batch: 'b', host: 'far' } }, batches: { b: { id: 'b', host: 'far', goals: [parent], at, state: 'placed', account: null, executionPath: 'capsule', hostClass: 'fixed' } } }));
      let outage = true;
      const board = new Map<string, string>([[parent, 'open']]);
      if (mode === 'complete') { board.set('ENT-LEDGER-UNIFY-1', 'green'); board.set('ENT-LEDGER-UNIFY-2', 'done'); }
      const ports = { hosts: () => ['far'], mail: () => true, readBatch: () => outage ? worker.batch : null,
        boardPredecessors: () => true, crossStatus: () => { if (mode === 'status-throws' && outage) throw new Error('status unavailable'); return mode === 'no-status' && outage ? new Map() : board; },
        cellAdd: (cell: { id: string }) => { if (mode === 'throws' && outage) throw new Error('ledger down'); if (board.has(cell.id)) return 'exists' as const; board.set(cell.id, 'open'); return 'added' as const; },
      } as unknown as ConductorPorts;
      const d = { dir, now: new Date('2026-12-22T07:10:00Z'), runId: mode, policy: loadFleetConductorPolicy(), ports, deferChores: true };
      nodeHarvest(d);
      if (mode === 'throws') assert.equal(readLedger(d).batches.b!.state, 'placed');
      if (mode === 'no-status' || mode === 'status-throws') {
        assert.deepEqual([...board.keys()].sort(), ['ENT-LEDGER-UNIFY', 'ENT-LEDGER-UNIFY-1', 'ENT-LEDGER-UNIFY-2']);
        assert.deepEqual(readLedger(d).prereqs?.[parent]?.names, ['ENT-LEDGER-UNIFY-1', 'ENT-LEDGER-UNIFY-2']);
      }
      outage = false;
      nodeHarvest(d);
      const l = readLedger(d);
      if (mode === 'complete') assert.match(l.goals[parent]!.summary ?? '', /already complete/i);
      else {
        assert.deepEqual([...board.keys()].sort(), ['ENT-LEDGER-UNIFY', 'ENT-LEDGER-UNIFY-1', 'ENT-LEDGER-UNIFY-2']);
        assert.deepEqual(l.prereqs?.[parent]?.names, ['ENT-LEDGER-UNIFY-1', 'ENT-LEDGER-UNIFY-2']);
        assert.equal(l.batches.b!.state, 'harvested');
      }
    }
    return { ok: true };
  },
}];
