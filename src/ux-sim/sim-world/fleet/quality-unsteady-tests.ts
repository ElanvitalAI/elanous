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
    assert.equal(existsSync(file), true, `U1 C1 E1 list of unsteady tests after one test passed and failed on the same commit: expected a list, observed ${existsSync(file) ? 'a list' : 'no list'}`);
    const ledger = JSON.parse(readFileSync(file, 'utf8'));
    const ids = ledger.rows.map((row: { testId: string }) => row.testId);
    assert.ok(ids.includes('suite > intermittent'), `C1 E1 U1 ledger IDs after mixed outcomes: expected to include "suite > intermittent", observed ${JSON.stringify(ids)}`);
    assert.ok(!ids.includes('suite > always red'), `E1 ledger IDs after failures on two commits: expected no suite > always red, observed ${JSON.stringify(ids)}`);
    assert.equal(ledger.rows[0].failureRate, 0.5, `C1 E1 U1 first ledger entry failure rate after mixed outcomes: expected 0.5, observed ${ledger.rows[0].failureRate}`);
    assert.deepEqual(ledger.rows, [{ testId: 'suite > intermittent', failures: 1, observations: 2, failureRate: 0.5 }], `C1 E1 U1 ledger entries after mixed outcomes: expected ${JSON.stringify([{ testId: 'suite > intermittent', failures: 1, observations: 2, failureRate: 0.5 }])}, observed ${JSON.stringify(ledger.rows)}`);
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
    assert.deepEqual(ride.sentBack, [], `C2 returned cars after intermittent failure: expected [], observed ${JSON.stringify(ride.sentBack)}`);
    assert.deepEqual(ride.culprits, [], `C2 landings sent back as culprits after the listed test failed: expected [], observed ${JSON.stringify(ride.culprits)}`);
    assert.equal(ride.landed.length, 1, `C2 landed car count after intermittent failure: expected 1, observed ${ride.landed.length}`);
    { const observed = shard(a, 1, 'RATCHET_TEST (fail) suite > intermittent [1ms]\nRATCHET_TEST (fail) suite > new failure [1ms]', [car]).verdict; assert.equal(observed, 'red', `C2 shard verdict with mixed intermittent and new failure: expected red, observed ${observed}`); }
    { const observed = shard(a, 1, 'RATCHET_TEST (fail) suite > intermittent [1ms]\nRATCHET_INCOMPLETE', [car]).verdict; assert.equal(observed, 'red', `C2 shard verdict with incomplete shard output: expected red, observed ${observed}`); }
    { const observed = shard(a, 1, 'RATCHET_TEST (fail) suite > intermittent [1ms]\nterminated by signal SIGTERM', [car]).verdict; assert.equal(observed, 'red', `C2 shard verdict with terminated shard output: expected red, observed ${observed}`); }
    { const observed = shard(a, 1, 'unknown', [car]).verdict; assert.equal(observed, 'red', `C2 shard verdict with unknown shard output: expected red, observed ${observed}`); }
    { const observed = shard(a, 2, '', [car]).verdict; assert.equal(observed, 'unmeasured', `C2 shard verdict with empty shard output with exit 2: expected unmeasured, observed ${observed}`); }
    { const observed = shard(a, 1, 'RATCHET_TEST (fail) suite > intermittent [1ms]').verdict; assert.equal(observed, 'red', `C2 shard verdict with intermittent failure without a car: expected red, observed ${observed}`); }
    await knownTestTick(root, new Date('2026-12-24T00:00:00Z'));
    const matchingFailures = failures(root).filter(f => f.ref === 'suite > intermittent').map(f => f.ref);
    assert.equal(matchingFailures.length > 0, true, `C2 repair requests for the listed test after the repair tick: expected at least 1, observed ${matchingFailures.length}`);
    ctx.recorder.event('unsteady-observed', { rows: ledger.rows });
    return { ok: true };
  },
}];
