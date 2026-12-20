import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { serveLandTrain } from '../../../cli/land-train-cli.js';
import { setOpsValue } from '../../../kit/ops-values/live.js';
import { emptyTrainResult } from '../../../land-graph/train/body.js';
import { loadLandTrainPolicyFile } from '../../../land-graph/train/live.js';
import { parseLandTrainPolicy, type Car } from '../../../land-graph/train/plan.js';
import { fileQueueStore } from '../../../land-graph/train/queue.js';
import type { SimWorldScenario } from '../types.js';

export async function runThroughputScene(stateRoot: string) {
  const set = async (path: string, value: number, ok = true) => {
    const result = await setOpsValue({ key: 'land-train.yaml#' + path, value, by: 'GUARDIAN', why: 'Synthetic queue pressure' }, { stateRoot });
    assert.equal(result.ok, ok, result.error ?? path);
  };
  await set('intake.workers', 1);
  await set('intake.repair_workers', 0);
  await set('train.max_cars', 1);
  await set('train.min_cars', 2);
  const initial = parseLandTrainPolicy(loadLandTrainPolicyFile(undefined, stateRoot));
  const file = join(stateRoot, 'lane.queue');
  writeFileSync(file, '101\n102\n103\n');
  const queue = fileQueueStore(file);
  const paths = { stateRoot, seatState: stateRoot, repo: stateRoot, tools: stateRoot, ledgerFile: join(stateRoot, 'train.jsonl'),
    landLock: join(stateRoot, 'lock'), predictorFile: join(stateRoot, 'predictor'), knowhowFile: join(stateRoot, 'lessons') };
  const picks: number[][] = [];
  let release!: () => void;
  const held = new Promise<void>(done => { release = done; });
  let waits = 0;
  const env = {
    NODE_ENV: 'test',
    LAND_TRAIN_QUEUE: file,
    ELANOUS_PREGATE_GREEN_DIR: join(stateRoot, 'green'),
  } satisfies NodeJS.ProcessEnv;
  assert.equal(env.NODE_ENV, 'test');
  const result = await serveLandTrain(initial, paths, {
    queue, ledger() {}, stop: () => !queue.read().length,
    resolve: async prs => ({ skipped: [], cars: prs.map((pr): Car => ({ pr, head: String(pr).padStart(40, 'a'),
      files: ['src/example-' + pr + '.ts'], changedLines: 1, priorRefusals: 0, receipt: 'GREEN', reviewCleared: true })) }),
    async runTrain(cars, hooks) {
      const p = hooks!.pickPolicy!;
      picks.push([cars.length, p.intake.workers, p.intake.repairWorkers, p.train.maxCars, p.train.minCars!]);
      await held;
      const done = emptyTrainResult();
      done.status = 'done';
      for (const car of cars) done.landed.push({ pr: car.pr, head: car.head, train: 1 });
      return done;
    },
  }, { async wait() {
    await new Promise<void>(done => setImmediate(done));
    if (++waits === 1) {
      assert.deepEqual(picks, [[1, 1, 0, 1, 2]]);
      await set('intake.workers', 2);
      await set('train.max_cars', 2);
      await set('intake.workers', 17, false);
      await set('train.max_cars', 0, false);
    } else {
      assert.deepEqual(picks, [[1, 1, 0, 1, 2], [2, 2, 0, 2, 2]]);
      release();
    }
  } }, undefined, env);
  assert.deepEqual(result.landed.sort(), [101, 102, 103]);
  return picks;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-TRAIN-THROUGHPUT-OPS-VALUES-PROOF',
  title: 'A live train picks up new worker and car limits while another train runs',
  async run(ctx) {
    ctx.recorder.event('train.picks', { picks: await runThroughputScene(ctx.universeRoot) });
    return { ok: true };
  },
}];
