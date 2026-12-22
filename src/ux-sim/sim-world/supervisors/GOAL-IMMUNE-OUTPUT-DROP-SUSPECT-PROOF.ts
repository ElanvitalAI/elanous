import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseWorldRowsPolicy, worldRows, type WorldInput } from '../../../kit/res-organs/world-rows.js';
import { capacityJointPath, readActs, suspectDoor, worldRowsPolicyPath } from '../../../kit/res-organs/world-rows-live.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-IMMUNE-OUTPUT-DROP-SUSPECT-PROOF',
  title: 'Zero landings preserve every hypothesis and verification in the COS and guardian joint ledger',
  async run(ctx) {
    const { policy, errors } = parseWorldRowsPolicy(readFileSync(worldRowsPolicyPath(), 'utf8'), { hq: ctx.universeRoot });
    assert.deepEqual(errors, []);
    assert.ok(policy);
    const at = '2026-12-21T12:00:00.000Z';
    const target = 'pipeline:lands_60m';
    const unknown = { unobservable: 'Outside this synthetic scene' };
    const input: WorldInput = { desk: unknown, spotGraph: unknown, hosts: [], accounts: unknown,
      clamps: [], registryDrift: 0, nowMs: Date.parse(at), pipeline: { at, measures: { lands_60m: 0 } } };
    assert.ok(worldRows(input, policy).choices.some(c => c.action === 'suspect' && c.target === target));
    assert.ok(!worldRows({ ...input, pipeline: { at, measures: { lands_60m: 1000 } } }, policy)
      .choices.some(c => c.target === target));
    assert.ok(!worldRows({ ...input, pipeline: unknown }, policy).choices.some(c => c.target === target));
    const root = join(ctx.universeRoot, 'output-drop');
    const calls: string[][] = [];
    // The same live door used by the guardian CLI; only external command execution is synthetic.
    const result = suspectDoor(root, policy, { target }, argv => {
      calls.push([...argv]);
      return { status: 0, out: '{"bottleneck":"review"}' };
    }, at);
    assert.equal(result.ok, true);
    const rows = readFileSync(capacityJointPath(root), 'utf8').trim().split('\n').map(l => JSON.parse(l));
    const hypotheses = rows.filter(r => r.kind === 'hypothesis');
    assert.ok(hypotheses.length >= 3);
    assert.deepEqual(hypotheses.map(r => r.id), ['H1-gate', 'H2-land', 'H3-review', 'H4-supply']);
    assert.deepEqual(hypotheses.map(r => r.verdict), ['refuted', 'refuted', 'confirmed', 'refuted']);
    for (const row of hypotheses) {
      assert.equal(row.target, target);
      assert.equal(row.action, 'suspect');
      assert.equal(row.at, at);
      assert.equal(row.by, 'GUARDIAN');
      assert.ok(row.owner && row.hypothesis);
      assert.deepEqual(row.verify, ['eln', 'pipeline', 'check', '--json']);
      assert.equal(row.status, 0);
    }
    assert.ok(calls.some(argv => argv.includes('--to') && argv.includes('COS')));
    assert.equal(hypotheses[2].actionStatus, 0);
    assert.equal(readActs(root).acts.length, 1); // evidence never becomes extra recovery attempts
    assert.equal(readActs(root).acts[0]?.hypotheses?.length, 4);

    // A failed verifier that happens to print a matching token is unknown, never permission to act.
    const failedCalls: string[][] = [];
    const failed = suspectDoor(join(root, 'failed'), policy, { target }, argv => {
      failedCalls.push([...argv]);
      return { status: 1, out: '{"bottleneck":"review"}' };
    }, at);
    assert.equal(failed.ok, false);
    assert.ok('hypotheses' in failed);
    assert.ok(failed.hypotheses.every(h => h.verdict === 'unobserved'));
    assert.deepEqual(failed.confirmed, []);
    assert.ok(!failedCalls.some(argv => argv.some(a => a.includes('H3-review:'))));

    const blocked = join(root, 'blocked');
    mkdirSync(blocked, { recursive: true });
    writeFileSync(join(blocked, 'capacity'), 'Synthetic write failure');
    const writeFailure = suspectDoor(blocked, policy, { target }, () => ({ status: 0, out: '{"bottleneck":"review"}' }), at);
    assert.equal(writeFailure.ok, false);
    assert.deepEqual(writeFailure.failed, ['joint-ledger']);
    assert.equal(readActs(blocked).acts[0]?.hypotheses?.length, 4);
    ctx.recorder.event('immune.output-drop.suspect', { hypotheses: hypotheses.length, jointLedger: true,
      failedVerification: 'unobserved', processLifecycle: 'not applicable: no process lifecycle changes' });
    return { ok: true };
  },
}];
