import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { emptyTrainResult } from '../../../land-graph/train/body.js';
import { parseLandTrainPolicy } from '../../../land-graph/train/plan.js';
import { fileQueueStore, serveQueue } from '../../../land-graph/train/queue.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TRAIN-UNLOAD-KEEPS-QUEUE',
  title: 'Unloaded held train car stays queued and retries after backoff',
  async run(ctx) {
    const file = join(ctx.universeRoot, 'hq-lane.queue');
    writeFileSync(file, '43034|p0 operator memo\n');
    const queue = fileQueueStore(file);
    const policy = parseLandTrainPolicy(readFileSync(new URL('../../../../graphs/policies/land-train.yaml', import.meta.url), 'utf8'));
    policy.intake = { ...policy.intake, workers: 1, idleSec: 0.001, holdBackoffSec: 10 };
    const head = 'a'.repeat(40);
    let clock = 0; let runs = 0; let queued = ''; let earlyRuns = -1;
    const result = await serveQueue({
      queue, now: () => clock, ledger: () => {},
      resolve: async (prs) => ({ cars: prs.map(pr => ({ pr, head, files: ['src/car.ts'], changedLines: 1, priorRefusals: 0, receipt: 'green' })), skipped: [] }),
      runTrain: async () => {
        runs++;
        if (runs === 1) return { ...emptyTrainResult(), status: 'done', sentBack: [{ pr: 43034, why: 'hold', park: { head, backoff: true } }] };
        return { ...emptyTrainResult(), status: 'done', landed: [{ pr: 43034, head, train: 2 }] };
      },
      wait: async () => {
        if (clock === 0) { queued = readFileSync(file, 'utf8'); clock = 9999; }
        else { earlyRuns = runs; clock = 10000; }
      },
      stop: () => runs >= 2,
    }, policy);
    const ok = queued.includes('43034|p0') && queued.includes('operator memo') && earlyRuns === 1 && runs === 2 && result.landed.join(',') === '43034' && queue.read().length === 0;
    ctx.recorder.event('train-unload', { queued, earlyRuns, runs, landed: result.landed, manualReenqueues: 0 });
    return ok ? { ok: true } : { ok: false, diff: `queued=${queued} earlyRuns=${earlyRuns} runs=${runs} landed=${result.landed}` };
  },
}];
