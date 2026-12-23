// Exercise the real batch harvest against synthetic child-harness and subagent receipts.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadFleetConductorPolicy, nodeHarvest, readLedger, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FLEET-BODY-BRAIN-RAN-ROW', title: 'Harvest the brains that actually ran',
  async run(ctx) {
    const dir = join(ctx.universeRoot, 'fleet-conductor'); mkdirSync(dir, { recursive: true });
    const at = '2026-12-22T00:00:00.000Z';
    const batches = {
      capsule: { id: 'capsule', host: 'sim', goals: ['a', 'b', 'c'], state: 'placed', executionPath: 'capsule', at, brain: { route: 'requested', payer: 'requested' } },
      subagent: { id: 'subagent', host: 'sim', goals: ['d'], state: 'placed', executionPath: 'subagent', at, brain: { route: 'requested', payer: 'requested' } },
      unnamed: { id: 'unnamed', host: 'sim', goals: ['e'], state: 'placed', executionPath: 'capsule', at, brain: { route: 'requested', payer: 'requested' } },
    };
    const goals = Object.fromEntries(Object.values(batches).flatMap(b => b.goals.map(id => [id, { id, title: id, version: 'test', kind: 'review', world: 'fleet', priority: 'P2', done: '', route: 'goal', why: '', status: 'placed', attempts: 0, at, triedHosts: [], batch: b.id, host: b.host }])));
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals, batches, pregates: {} }));
    const replies: Record<string, unknown[]> = {
      capsule: [{ id: 'a', selectedBrain: { name: 'alpha' } }, { id: 'b', selectedBrain: { name: 'beta' } }, { id: 'c', selectedBrain: { name: 'alpha' } }],
      subagent: [{ id: 'd', selectedBrain: { name: 'gamma' } }], unnamed: [{ id: 'e' }],
    };
    const ports = { hosts: () => ['sim'], readBatch: (_host: string, batch: string) => JSON.stringify({ plan: { slots: { slots: 1 } }, envelopes: replies[batch]!.map(e => ({ ...(e as object), state: 'failed', summary: 'task failed' })) }) } as unknown as ConductorPorts;
    const d = { dir, now: new Date(at), runId: 'sim', policy: loadFleetConductorPolicy(), ports };
    nodeHarvest(d, undefined, new Set(['capsule', 'subagent', 'unnamed']));
    const ledger = readLedger(d);
    const events = readFileSync(join(dir, 'events.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line) as { kind: string; batch: string; brainRan?: string });
    const facts = ['capsule', 'subagent', 'unnamed'].map(id => ({ row: ledger.batches[id]?.brainRan ?? null, event: events.find(e => e.kind === 'batch-harvested' && e.batch === id)?.brainRan ?? null }));
    const expected = [{ row: 'alpha, beta', event: 'alpha, beta' }, { row: 'gamma', event: 'gamma' }, { row: null, event: null }];
    ctx.recorder.event('brain-ran', { facts });
    return JSON.stringify(facts) === JSON.stringify(expected) ? { ok: true } : { ok: false, reason: 'harvested brains differ', diff: JSON.stringify({ facts, expected }) };
  },
}];
