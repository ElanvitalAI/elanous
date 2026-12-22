import { strict as assert } from 'node:assert';
import { join } from 'node:path';
import { failures, submitFailure, sweepFailures } from '../../../kit/failure-inbox/index.js';
import { failureNumbers } from '../../../kit/failure-inbox/numbers.js';
import { nodeHarvest, nodePlace, readLedger } from '../../../kit/fleet-conductor/graph-nodes.js';
import { writeJsonAtomic } from '../../../kit/homeostasis/ledger.js';
import { loadPipelineCheckPolicy } from '../../../kit/pipeline-check/index.js';
import { admittedWorkers } from '../fleet/admitted-workers.js';
import type { SimWorldScenario } from '../types.js';
import { world } from './goal-fleet-host-multi-batch-proof.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'IMMUNE-FAIL-INTAKE-DEDUPE-SIGNATURE',
  title: 'Recurring failure keeps one recovery cell through handoff and landing',
  async run(ctx) {
    const { universeRoot: root, seed } = ctx;
    const { d, capsules } = world(ctx, 'workers', { goals: 0 });
    const now = +d.now;
    const dir = loadPipelineCheckPolicy().sources.paths.conductor_dir!.replace('{stateRoot}', root);
    const ref = 'probe-' + seed;
    // host is a HEAL kind on main (HEAL mail, no recovery cell); signature dedupe also covers other · loop.
    const report = { kind: 'other' as const, ref, signature: 'fleet-canary:probe/timeout' };
    const cells: string[] = [];
    const sweep = () => sweepFailures(root, now, { register: (_, cell) => cells.push(cell.id) });
    const first = await submitFailure('Probe timeout on build A', report, root, now);
    if (seed % 2) await sweep();
    const second = await submitFailure('Probe timeout on build B', { ...report, evidence: 'run-B' }, root, now);
    await sweep();
    assert.equal(second.id, first.id);
    const cell = 'FU-RECOVERY-' + first.id;
    assert.deepEqual(cells, [cell]);
    assert.deepEqual(Object.keys(readLedger({ dir }).goals), cells);
    assert.equal(failures(root)[0]?.count, 2);
    assert.equal(failures(root)[0]?.evidence, 'run-B');
    assert.equal(failureNumbers(root, now).failure_duplicate_merge_rate, 0.5);

    const deps = { ...d, dir, ports: { ...d.ports, readBatch: () => ({ unreachable: 'silent' }) } };
    nodePlace(deps);
    assert.equal(capsules.length, 1);
    for (let i = 0; i < d.policy.placement.unreachableTicks; i++) nodeHarvest(deps);
    assert.equal(readLedger(deps).goals[cell]?.status, 'verified');
    const next = ref + '-replacement';
    nodePlace({ ...deps, runId: 'retry', ports: { ...deps.ports, hosts: admittedWorkers([next]) } });
    assert.equal(readLedger(deps).goals[cell]?.host, next);
    assert.equal(capsules.length, 2);
    const pr = 100 + seed;
    const result = { plan: { slots: { slots: 1 } }, envelopes: [{ id: cell, state: 'done',
      summary: `CHILD_RESULT ${cell} pr=${pr} head=${'a'.repeat(12)} expect=green` }] };
    nodeHarvest({ ...deps, ports: { ...deps.ports, hosts: admittedWorkers([next]), readBatch: () => JSON.stringify(result) } });
    await sweep();
    assert.equal(failures(root)[0]?.status, 'fixing');
    writeJsonAtomic(join(root, 'land-graph/cell-link-state.json'), { done: { [pr]: d.now.toISOString() } });
    writeJsonAtomic(join(root, 'loop-agents/judge-butler/pr-facts.json'), {});
    await sweep();
    assert.equal(readLedger(deps).goals[cell]?.status, 'done');
    assert.equal(failures(root)[0]?.proof, 'PR merged #' + pr);
    assert.equal(failureNumbers(root, now).open, 0);
    assert.deepEqual(cells, [cell]);
    const recurrence = await submitFailure(first.line, report, root, now);
    assert.notEqual(recurrence.id, first.id);
    for (const change of [{ ref: next }, { signature: 'different' }, { kind: 'loop' as const }])
      await submitFailure(first.line, { ...report, ...change }, root, now);
    assert.equal(failureNumbers(root, now).open, 4);
    return { ok: true };
  },
}];
