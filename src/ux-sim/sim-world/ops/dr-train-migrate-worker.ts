// Two isolated serve processes use the shipped serve entry and train graph. Only the PR/merge/check devices are simulated.
import { appendFileSync, existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { serveLandTrain } from '../../../cli/land-train-cli.js';
import { runLandTrain, type TrainPorts } from '../../../land-graph/train/body.js';
import { livePaths, loadLandTrainPolicyFile } from '../../../land-graph/train/live.js';
import { parseLandTrainPolicy } from '../../../land-graph/train/plan.js';
import { fileQueueStore, landTrainQueuePath } from '../../../land-graph/train/queue.js';

const [root, side] = process.argv.slice(2);
if (!root || !['office', 'cloud'].includes(side ?? '')) throw new Error('expected isolated root and headquarters');
const env = { ...process.env, HOME: root, ELANOUS_STATE_DIR: root, ELANOUS_STATE_DIR_SOURCE: 'derived', LAND_TRAIN_REPO: root };
const file = landTrainQueuePath(root, {});
const ledgerFile = join(root, 'land-graph', 'train.jsonl');
const paths = { ...livePaths(env), stateRoot: root, seatState: root, repo: root, ledgerFile };
const policy = parseLandTrainPolicy(loadLandTrainPolicyFile());
policy.intake = { ...policy.intake, workers: 1, idleSec: 1, holdBackoffSec: 10 };
policy.train = { ...policy.train, minCars: 1, maxCars: 1 };
const head = 'a'.repeat(40);
let clock = 0;
let completed = false;
const ledger = (row: Record<string, unknown>) => appendFileSync(ledgerFile, JSON.stringify({ at: new Date(clock).toISOString(), ...row }) + '\n');
const ports: TrainPorts = {
  now: () => clock,
  main: async () => 'b'.repeat(40),
  build: async (_main, cars) => ({ commit: 'c'.repeat(40), merged: [...cars], conflicts: [] }),
  check: async () => ({ verdict: 'green', detail: 'synthetic check passed' }),
  land: async car => {
    if (side === 'office' && car.pr === 101) {
      writeFileSync(join(root, 'office-held'), 'held');
      while (!existsSync(join(root, 'release-hold'))) await Bun.sleep(10);
      return { landed: false, unproven: true, detail: 'transient' };
    }
    appendFileSync(join(root, 'merge-device.jsonl'), JSON.stringify({ side, pr: car.pr, at: clock }) + '\n');
    return { landed: true, detail: 'synthetic merge', mergeSha: 'd'.repeat(40) };
  },
  ledger,
};
await serveLandTrain(policy, paths, {
  queue: fileQueueStore(file), ledger, now: () => clock, currentPolicy: () => policy,
  resolve: async prs => ({ cars: prs.map(pr => ({ pr, head, files: [`src/${pr}.ts`], changedLines: 1, priorRefusals: 0, receipt: 'green', reviewCleared: true })), skipped: [] }),
  runTrain: async (cars, hooks) => {
    appendFileSync(join(root, 'departures.jsonl'), JSON.stringify({ side, cars: cars.map(car => car.pr), at: clock }) + '\n');
    const result = await runLandTrain(cars, ports, policy, { root: join(root, side + '-graph'), ...hooks });
    if (side === 'cloud' && result.landed.some(car => car.pr === 101)) completed = true;
    return result;
  },
  stop: () => side === 'cloud' && (completed || clock > 12000),
}, { wait: async () => { if (side === 'cloud') clock += 1000; await Bun.sleep(10); } }, undefined, env);
