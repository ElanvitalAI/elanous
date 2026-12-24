// SUBAGENT-RESULT-COUNTS-FOR-ITS-BRAIN — what a subagent did is counted for the brain that did it, so a brake opens after good work.
// On 12-24 from 05:17 terra delivered 11 of 13 finished repairs in subagents, and its row still said «5 runs without a result»: a subagent's result names who
// answered (`answeredBy`), and the harvest read only `selectedBrain`. Real: harvest, the brain book. Synthetic: the result files, as read from two spots.
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { brainFaults, foldBrainFacts, type BrainFact } from '../../../kit/brain-door/ledger.js';
import { loadFleetConductorPolicy, nodeHarvest, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SUBAGENT-RESULT-COUNTS-FOR-ITS-BRAIN',
  title: 'A result from a subagent is counted for the brain of its batch, and opens the brake',
  run(ctx) {
    const at = '2026-12-23T20:17:00.000Z', now = new Date('2026-12-23T20:25:00.000Z');
    const harvest = (name: string, envelope: Record<string, unknown>, notice?: string) => {
      const dir = join(ctx.universeRoot, name, 'fleet-conductor'), told: { route: string; ok: boolean; cause?: string }[] = []; mkdirSync(dir, { recursive: true });
      const brain = { route: 'terra-team', payer: 'codex', model: 'sim-model', relay: true };
      writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ pregates: {}, goals: { G: { id: 'G', version: '0.4.26', title: 'G', kind: 'implement', world: 'ops', priority: 'P0', done: 'd', route: 'goal', why: '', status: 'placed', attempts: 0, at, triedHosts: [], goal: 'Do it.', batch: 'b', host: 'far' } },
        batches: { b: { id: 'b', host: 'far', goals: ['G'], at, state: 'placed', account: null, executionPath: 'subagent', hostClass: 'spot', brain } } }));
      const ports = { mail: () => true, readBatch: () => JSON.stringify({ plan: { slots: { slots: 1 } }, envelopes: [{ id: 'G', body: 'subagent', ...envelope }] }), prView: () => null,
        brainWorked: (_h: string, b: { route: string }, r: { ok: boolean }, cause?: string) => { told.push({ route: b.route, ok: r.ok, ...(cause ? { cause } : {}) }); } } as unknown as ConductorPorts;
      nodeHarvest({ dir, now, runId: 'sim', policy: loadFleetConductorPolicy(), ports }, notice);
      return told;
    };
    const answeredBy = [{ provider: 'acp:hq', model: 'sim-model' }], done = { state: 'done', summary: `CHILD_RESULT G pr=7 head=${'a'.repeat(40)}` };
    // C1 good work counts for the brain of the batch; work without a result counts against it
    const good = harvest('good', { ...done, answeredBy }); assert.deepEqual(good, [{ route: 'terra-team', ok: true }]);
    assert.deepEqual(harvest('bad', { state: 'failed', summary: 'max turns', answeredBy }).map(t => [t.route, t.ok]), [['terra-team', false]]);
    // … also when a reclaim notice brings the result in before its turn
    assert.deepEqual(harvest('notice', { ...done, answeredBy }, 'far'), good);
    // E1 no brain answered (the body never started): nothing is said about one
    assert.deepEqual(harvest('none', done), []); assert.deepEqual(harvest('empty', { ...done, answeredBy: [] }), []);
    // C2 that one result opens the brake
    const run = (min: number, ok: boolean): BrainFact => ({ event: 'brain-observed', at: new Date(+now + min * 60_000).toISOString(), by: 'sim', host: 'far', provider: 'codex', route: 'terra-team', fact: 'work', work: 'implement', done: ok, ...(ok ? {} : { fault: true }) });
    const lost = [1, 2, 3, 4, 5].map(m => run(-m, false)), left = (rows: BrainFact[]) => brainFaults(foldBrainFacts(rows), 'implement', 'codex', 'capsule', 0, 'far').here;
    assert.deepEqual([left(lost), left([...lost, ...good.map(t => run(0, t.ok))])], [5, 0]);
    ctx.recorder.event('counted', { good });
    return Promise.resolve({ ok: true });
  },
}];
