// QUALITY-UNSTEADY-TESTS: explicit test outcomes from the real shard result enter the observation ledger.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { runLandTrain, type TrainPorts } from '../../../land-graph/train/body.js';
import { parseLandTrainPolicy, type Car } from '../../../land-graph/train/plan.js';
import { finishShard, type LivePaths } from '../../../land-graph/train/live.js';
import { knownTestTick } from '../../../land-graph/train/known-test-repair.js';
import { failures } from '../../../kit/failure-inbox/index.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'QUALITY-UNSTEADY-TESTS',
  title: 'Conflicting test outcomes on identical code are tracked with their share',
  async run(ctx) {
    const root = ctx.universeRoot;
    mkdirSync(root, { recursive: true });
    const paths = { stateRoot: root, ledgerFile: join(root, 'train.jsonl') } as LivePaths;
    const shard = (commit: string, rc: number, text: string, cars: readonly Car[] = []) => finishShard(paths, 'ratchet', { host: 'sim', spot: false }, 'sim', cars, false, 1000, 1,
      { rc, out: text }, { commit });
    const a = 'a'.repeat(40), b = 'b'.repeat(40);
    shard(a, 1, 'RATCHET_TEST (fail) suite > intermittent [1ms]');
    shard(a, 0, 'RATCHET_TEST (pass) suite > intermittent [2ms]');
    shard(a, 1, 'RATCHET_TEST (fail) suite > always red [1ms]');
    shard(b, 1, 'RATCHET_TEST (fail) suite > always red [1ms]');
    const file = join(root, 'land-graph/unsteady-tests.json');
    assert.ok(existsSync(file), 'a test that gave both answers on the same code is not listed on the shipped path: no list was written');
    const ledger = JSON.parse(readFileSync(file, 'utf8'));
    const ids = ledger.rows.map((row: { testId: string }) => row.testId);
    assert.ok(ids.includes('suite > intermittent'), `a test that gave both answers on the same code is not listed: ${ids.join(', ') || 'the list is empty'}`);
    assert.ok(!ids.includes('suite > always red'), 'a test that is always red on new code is listed as unsteady');
    assert.equal(ledger.rows[0].failureRate, 0.5, `the listed test does not carry its share: expected 0.5, observed ${ledger.rows[0].failureRate}`);
    assert.deepEqual(ledger.rows, [{ testId: 'suite > intermittent', failures: 1, observations: 2, failureRate: 0.5 }]);
    const car: Car = { pr: 7001, head: 'd'.repeat(40), files: ['src/feature/new.ts'], changedLines: 12, priorRefusals: 0, receipt: 'sim' };
    const policy = parseLandTrainPolicy(readFileSync(resolve(import.meta.dir, '../../../../graphs/policies/land-train.yaml'), 'utf8'));
    const ports: TrainPorts = {
      main: async () => b,
      build: async (_main, cars) => ({ commit: a, merged: [...cars], conflicts: [] }),
      check: async (commit, _main, cars) => {
        if (!cars.length) return { verdict: 'green', detail: 'main green' };
        const result = shard(commit, 1, 'RATCHET_TEST (fail) suite > intermittent [1ms]', cars);
        return result.verdict === 'preempted' ? { verdict: 'unmeasured', detail: result.detail } : { ...result, verdict: result.verdict };
      },
      land: async () => ({ landed: true, detail: 'landed' }),
      now: () => 0,
      ledger: () => {},
    };
    const ride = await runLandTrain([car], ports, policy, { root });
    assert.deepEqual(ride.sentBack, [], 'a landing was sent back for a listed test');
    assert.deepEqual(ride.culprits, [], 'a landing was blamed for a listed test');
    assert.equal(ride.landed.length, 1, 'a landing with only a listed test red did not land');
    assert.equal(shard(a, 1, 'RATCHET_TEST (fail) suite > intermittent [1ms]\nRATCHET_TEST (fail) suite > new failure [1ms]', [car]).verdict, 'red');
    assert.equal(shard(a, 1, 'RATCHET_TEST (fail) suite > intermittent [1ms]\nRATCHET_INCOMPLETE', [car]).verdict, 'red');
    assert.equal(shard(a, 1, 'RATCHET_TEST (fail) suite > intermittent [1ms]\nterminated by signal SIGTERM', [car]).verdict, 'red');
    assert.equal(shard(a, 1, 'unknown', [car]).verdict, 'red');
    assert.equal(shard(a, 2, '', [car]).verdict, 'unmeasured');
    assert.equal(shard(a, 1, 'RATCHET_TEST (fail) suite > intermittent [1ms]').verdict, 'red');
    await knownTestTick(root, new Date('2026-12-24T00:00:00Z'));
    assert.equal(failures(root).some(f => f.ref === 'suite > intermittent'), true, 'the repair goal of the listed test did not start');
    ctx.recorder.event('unsteady-observed', { rows: ledger.rows });
    return { ok: true };
  },
}];
