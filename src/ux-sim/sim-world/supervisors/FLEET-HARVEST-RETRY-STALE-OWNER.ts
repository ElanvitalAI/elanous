import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadFleetConductorPolicy, nodeHarvest, nodeAutopsy, nodeCards, readLedger, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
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
    const recipients: string[] = [];
    const ports = { hosts: () => ['synthetic'], readBatch: () => output, mail: (key: string, _from: string, to: string) => { if (key === 'fleet-card:A:0') recipients.push(to); return true; } } as unknown as ConductorPorts;
    const d = { dir, now, policy: loadFleetConductorPolicy(), ports, runId: 'retry-scene' };
    nodeHarvest(d, undefined, new Set(['first']));
    const first = readLedger(d);
    const before = first.goals.A;
    if (!before || before.stage !== 'S6' || before.owner !== 'TC') return { ok: false, reason: 'first failure was not recorded', diff: JSON.stringify(before) };
    // Set up the next placed batch, preserving the first harvest's product-written diagnosis.
    before.status = 'placed'; before.batch = 'retry';
    before.unnamedRetry = { batch: 'first', host: 'another-host' };
    first.batches.retry = { ...first.batches.first!, id: 'retry', state: 'placed', goals: ['A', 'B', 'C', 'D'] };
    first.goals.B = { ...before, id: 'B', title: 'B', batch: 'retry' };
    first.goals.C = { ...before, id: 'C', title: 'C', batch: 'retry', done: 'without a PR' };
    first.goals.D = { ...before, id: 'D', title: 'D', batch: 'retry' };
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify(first));
    // graph-nodes.ts nodeHarvest noticeHost: harvest completed lanes without consuming unfinished lanes.
    const completed = `CHILD_RESULT C pr=none test-green ${'a'.repeat(40)} 1 pass 0 fail`;
    output = JSON.stringify({ envelopes: [{ id: 'C', state: 'done', testedGreen: true, summary: completed }] });
    nodeHarvest(d, 'synthetic', new Set(['retry']));
    const checkpoint = readLedger(d);
    assert.equal(checkpoint.goals.C?.status, 'done');
    assert.equal(checkpoint.goals.C?.summary, completed);
    assert.equal(checkpoint.goals.D?.status, 'placed');
    assert.deepEqual([checkpoint.goals.D?.stage, checkpoint.goals.D?.reason, checkpoint.goals.D?.owner], [before.stage, before.reason, before.owner]);
    output = JSON.stringify({ plan: { slots: { slots: 1 } }, envelopes: [{ id: 'B', state: 'failed', summary: 'No space left on device', stage: 'S2', reason: 'host/disk', owner: 'GUARDIAN' }, { id: 'D', state: 'failed', summary: 'error TS2345' }] });
    nodeHarvest(d, undefined, new Set(['retry']));
    const harvested = readLedger(d);
    const after = harvested.goals.A;
    // graph-nodes.ts nodeHarvest missing-envelope branch assigns this summary to the live goal.
    assert.equal(after?.summary, 'batch finished without an envelope for this goal');
    // graph-nodes.ts nodeHarvest copies stage, reason, owner and summary from each envelope.
    assert.deepEqual([harvested.goals.B?.status, harvested.goals.B?.summary, harvested.goals.B?.stage, harvested.goals.B?.reason, harvested.goals.B?.owner], ['autopsy', 'No space left on device', 'S2', 'host/disk', 'GUARDIAN']);
    assert.equal(harvested.goals.C?.status, 'done');
    assert.equal(harvested.goals.C?.summary, completed);
    assert.equal(harvested.goals.D?.status, 'autopsy');
    assert.equal(harvested.goals.D?.summary, 'error TS2345');
    if (!after || after.status !== 'autopsy' || after.stage !== undefined || after.reason !== undefined || after.owner !== undefined) return { ok: false, reason: 'missing envelope retained old diagnosis', diff: JSON.stringify(after) };
    nodeAutopsy(d);
    const diagnosed = readLedger(d).goals.A;
    if (diagnosed?.cls === before.reason || diagnosed?.owner === before.owner) return { ok: false, reason: 'autopsy attributed retry to old owner', diff: JSON.stringify(diagnosed) };
    // graph-nodes.ts nodeCards routes by stage/reason/owner: a missing receipt must use the default.
    assert.equal(diagnosed?.status, 'card');
    assert.notEqual(d.policy.cards.to, before.owner);
    nodeCards(d);
    assert.deepEqual(recipients, [d.policy.cards.to]);
    assert.equal(readLedger(d).goals.A?.status, 'carded');
    ctx.recorder.event('retry-no-envelope', { first: { stage: before.stage, reason: before.reason, owner: before.owner }, after, diagnosed });
    return { ok: true };
  },
}];
