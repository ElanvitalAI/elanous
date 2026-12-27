import { strict as assert } from 'node:assert';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadFleetConductorPolicy, readLedger, runConductorNode, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'B9-CORE-49846-5', title: 'Unreadable completion facts do not abort harvest',
  async run(ctx) {
    for (const source of ['cross', 'main'] as const) {
      const dir = join(ctx.universeRoot, source); mkdirSync(dir, { recursive: true });
      const now = new Date('2026-12-23T00:00:00Z'), at = now.toISOString();
      const goal = { id: 'CELL', version: 'test', kind: 'implement', world: 'ops', priority: 'P0', title: 'cell', done: '', route: 'goal', why: '', status: 'placed', batch: 'batch', attempts: 0, at, triedHosts: [] };
      writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { CELL: goal }, batches: { batch: { id: 'batch', host: 'fixture', goals: ['CELL'], at, state: 'placed', account: null } }, pregates: {} }));
      const fail = () => { throw new Error('read error'); };
      const ports = { hosts: () => ['fixture'], crossStatus: source === 'cross' ? fail : () => new Map(), mainSubjectsRead: source === 'main' ? fail : () => [], readBatch: () => JSON.stringify({ envelopes: [{ id: 'CELL', state: 'failed', summary: 'test failed' }] }) } as unknown as ConductorPorts;
      const d = { dir, now, runId: 'sim', policy: loadFleetConductorPolicy(), ports };
      const placed = join(ctx.universeRoot, `${source}-place`); mkdirSync(placed, { recursive: true });
      writeFileSync(join(placed, 'ledger.json'), JSON.stringify({ goals: { CELL: { ...goal, status: 'verified' } }, batches: {}, pregates: {} }));
      await runConductorNode('place', { ...d, dir: placed, ports: { ...ports, hosts: () => [] } });
      assert.notEqual(readLedger({ dir: placed }).goals.CELL?.status, 'done');
      await runConductorNode('harvest', d);
      assert.equal(readLedger(d).batches.batch?.state, 'harvested');
      assert.equal(readLedger(d).batches.batch?.outcomes?.length, 1);
      assert.ok(readFileSync(join(dir, 'events.jsonl'), 'utf8').includes('batch-harvested'));
    }
    return { ok: true };
  },
}];
