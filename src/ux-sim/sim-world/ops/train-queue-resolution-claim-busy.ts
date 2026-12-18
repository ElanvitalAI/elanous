// The existing land proof drives the real claim, tick and re-gate paths; also exercise an incomplete resolver result.
import { readFileSync } from 'node:fs';
import { parseLandTrainPolicy } from '../../../land-graph/train/plan.js';
import { parseQueue, pickTrain, type ServeDeps } from '../../../land-graph/train/queue.js';
import { simWorldScenarios as landProof } from '../land/GOAL-TRAIN-QUEUE-RESOLUTION-CLAIM-BUSY-PROOF.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TRAIN-QUEUE-RESOLUTION-CLAIM-BUSY',
  title: 'Train claim coordination and named intake waits',
  async run(ctx) {
    const proof = await landProof[0].run(ctx);
    if (!proof.ok) return proof;
    const rows: Record<string, unknown>[] = [];
    const deps: ServeDeps = {
      queue: { read: () => parseQueue('123'), take: () => {}, requeue: () => {} },
      resolve: async () => ({ cars: [], skipped: [] }), ledger: (row) => { rows.push(row); },
      runTrain: async () => { throw new Error('unexpected train'); }, wait: async () => {},
    };
    const policy = parseLandTrainPolicy(readFileSync(new URL('../../../../graphs/policies/land-train.yaml', import.meta.url), 'utf8'));
    await pickTrain(deps, policy, new Set(), new Set());
    const expected = [{ event: 'train.intake-skip', skipped: [{ pr: 123, kind: 'defer', reason: 'resolution-missing', why: 'queue resolution did not return a result' }] }];
    if (JSON.stringify(rows) !== JSON.stringify(expected)) return { ok: false, reason: 'missing resolution was not identified', diff: JSON.stringify(rows) };
    return { ok: true };
  },
}];
