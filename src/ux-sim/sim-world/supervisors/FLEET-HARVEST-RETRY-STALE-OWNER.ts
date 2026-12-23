import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadFleetConductorPolicy, nodeHarvest, nodeAutopsy, readLedger, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FLEET-HARVEST-RETRY-STALE-OWNER',
  title: 'A retry without an envelope does not inherit the previous failure owner',
  async run(ctx) {
    const dir = join(ctx.universeRoot, 'state', 'fleet-conductor');
    mkdirSync(dir, { recursive: true });
    const now = new Date('2026-12-15T00:00:00Z');
    const at = now.toISOString();
    const goal = (id: string) => ({ id, version: 'test', kind: 'implement', world: 'ops', priority: 'P0', title: id, done: '', route: 'goal', why: '', status: 'placed', attempts: 0, at, triedHosts: [], batch: 'first', host: 'synthetic' });
    const batch = (id: string, goals: string[]) => ({ id, host: 'synthetic', goals, at, state: 'placed', account: null, executionPath: 'capsule' });
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { A: goal('A') }, batches: { first: batch('first', ['A']) }, pregates: {} }));
    let output = JSON.stringify({ plan: { slots: { slots: 1 } }, envelopes: [{ id: 'A', state: 'failed', summary: 'error TS2345' }] });
    const ports = { hosts: () => ['synthetic'], readBatch: () => output } as unknown as ConductorPorts;
    const d = { dir, now, policy: loadFleetConductorPolicy(), ports, runId: 'retry-scene' };
    nodeHarvest(d, undefined, new Set(['first']));
    const first = readLedger(d);
    const before = first.goals.A;
    if (!before || before.stage !== 'S6' || before.owner !== 'TC') return { ok: false, reason: 'first failure was not recorded', diff: JSON.stringify(before) };
    // Set up the next placed batch, preserving the first harvest's product-written diagnosis.
    before.status = 'placed'; before.batch = 'retry';
    first.batches.retry = { ...first.batches.first!, id: 'retry', state: 'placed', goals: ['A', 'B'] };
    first.goals.B = { ...before, id: 'B', title: 'B', batch: 'retry' };
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify(first));
    output = JSON.stringify({ plan: { slots: { slots: 1 } }, envelopes: [{ id: 'B', state: 'failed', summary: 'unknown' }] });
    nodeHarvest(d, undefined, new Set(['retry']));
    const after = readLedger(d).goals.A;
    if (!after || after.status !== 'autopsy' || after.stage !== undefined || after.reason !== undefined || after.owner !== undefined) return { ok: false, reason: 'missing envelope retained old diagnosis', diff: JSON.stringify(after) };
    nodeAutopsy(d);
    const diagnosed = readLedger(d).goals.A;
    if (diagnosed?.cls === before.reason || diagnosed?.owner === before.owner) return { ok: false, reason: 'autopsy attributed retry to old owner', diff: JSON.stringify(diagnosed) };
    ctx.recorder.event('retry-no-envelope', { first: { stage: before.stage, reason: before.reason, owner: before.owner }, after, diagnosed });
    return { ok: true };
  },
}];
