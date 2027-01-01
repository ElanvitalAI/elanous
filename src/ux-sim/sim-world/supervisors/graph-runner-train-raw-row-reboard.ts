import { strict as assert } from 'node:assert';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { emptyTrainResult } from '../../../land-graph/train/body.js';
import { parseLandTrainPolicy } from '../../../land-graph/train/plan.js';
import { fileQueueStore, pickTrain, type ServeDeps } from '../../../land-graph/train/queue.js';
import type { SimWorldScenario } from '../types.js';

export async function proveRawRowReboard(root: string): Promise<void> {
  mkdirSync(root, { recursive: true });
  const file = join(root, 'raw-row.queue');
  writeFileSync(file, '101|old\n102|closed\n103|unrelated\n');
  const queue = fileQueueStore(file);
  const snapshots: string[] = [];
  const actualTransact = queue.transact;
  queue.transact = (update, options) => actualTransact(before => {
    snapshots.push(before);
    return update(before);
  }, options);
  const policy = parseLandTrainPolicy(readFileSync(join(import.meta.dir, '../../../../graphs/policies/land-train.yaml'), 'utf8'));
  let entered!: () => void;
  let resume!: () => void;
  const resolving = new Promise<void>(resolve => { entered = resolve; });
  const release = new Promise<void>(resolve => { resume = resolve; });
  const deps: ServeDeps = {
    queue,
    async resolve() {
      entered();
      await release;
      return { cars: [], skipped: [{ pr: 101, why: 'state CLOSED' }, { pr: 102, why: 'state CLOSED' }] };
    },
    ledger() {},
    runTrain: async () => emptyTrainResult(),
    wait: async () => {},
  };
  const picking = pickTrain(deps, policy, new Set(), new Set([103]));
  await resolving;
  assert.equal(queue.transact(before => `${before}101|new push\n`), true);
  resume();
  assert.deepEqual(await picking, []);
  assert.deepEqual(snapshots, [
    '101|old\n102|closed\n103|unrelated\n',
    '101|old\n102|closed\n103|unrelated\n101|new push\n',
  ]);
  assert.equal(readFileSync(file, 'utf8'), '103|unrelated\n101|new push\n');
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GRAPH-RUNNER-TRAIN-RAW-ROW-REBOARD',
  title: 'Train handoff preserves newly appended duplicate PR rows',
  async run(ctx) {
    try {
      await proveRawRowReboard(ctx.universeRoot);
      ctx.recorder.event('train.raw-row-reboard', { remaining: ['103|unrelated', '101|new push'] });
      return { ok: true };
    } catch (error) {
      return { ok: false, diff: String(error) };
    }
  },
}];
