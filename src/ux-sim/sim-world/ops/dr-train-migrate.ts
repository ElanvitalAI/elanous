// Partial DR evidence: a timed parked car remains held across a serve restart.
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { emptyTrainResult } from '../../../land-graph/train/body.js';
import { parseLandTrainPolicy } from '../../../land-graph/train/plan.js';
import { fileQueueStore, lastTimedParks, serveQueue } from '../../../land-graph/train/queue.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DR-TRAIN-MIGRATE',
  title: 'A queued timed park survives a serve restart',
  async run(ctx) {
    const file = join(ctx.universeRoot, 'hq-lane.queue');
    const ledgerFile = join(ctx.universeRoot, 'train.jsonl');
    writeFileSync(file, '101|p0\n'); writeFileSync(ledgerFile, '');
    const queue = fileQueueStore(file);
    const policy = parseLandTrainPolicy(readFileSync(new URL('../../../../graphs/policies/land-train.yaml', import.meta.url), 'utf8'));
    policy.intake = { ...policy.intake, workers: 1, idleSec: 1, holdBackoffSec: 10 };
    const head = 'a'.repeat(40); let clock = 0; let parked = false;
    const departures: number[] = [];
    const ledger = (row: Record<string, unknown>) => {
      appendFileSync(ledgerFile, JSON.stringify(row) + '\n');
      if (row.event === 'train.parked') parked = true;
    };
    const common = {
      queue, ledger, now: () => clock,
      resolve: async (prs: readonly number[]) => ({ cars: prs.map(pr => ({ pr, head, files: ['src/car.ts'], changedLines: 1, priorRefusals: 0, receipt: 'green' })), skipped: [] }),
    };
    await serveQueue({ ...common,
      runTrain: async () => ({ ...emptyTrainResult(), status: 'done', sentBack: [{ pr: 101, why: 'transient', park: { head, backoff: true } }] }),
      wait: async () => { await Promise.resolve(); }, stop: () => parked,
    }, policy);
    const queuedBefore = readFileSync(file, 'utf8');
    await serveQueue({ ...common, recentTimedParks: () => lastTimedParks(readFileSync(ledgerFile, 'utf8')),
      runTrain: async () => { departures.push(clock); return { ...emptyTrainResult(), status: 'done', landed: [{ pr: 101, head, train: 1 }] }; },
      wait: async () => { clock += 1000; }, stop: () => departures.length > 0 || clock > 12000,
    }, policy);
    const remaining = queue.read();
    ctx.recorder.event('timed-park-restart', { queuedBefore, departures, remaining });
    return queuedBefore.includes('101|') && queuedBefore.includes('parked:') && departures.join(',') === '10000' && remaining.length === 0
      ? { ok: true } : { ok: false, diff: `queued=${queuedBefore} departures=${departures} remaining=${JSON.stringify(remaining)}` };
  },
}];
