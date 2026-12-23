import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runLandTrain, type TrainPorts } from '../../../land-graph/train/body.js';
import { parseLandTrainPolicy, type Car } from '../../../land-graph/train/plan.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LAND-ONE-BAD-PR-KEEPS-TRAIN', title: 'Unreadable PR does not stop the landing train',
  async run(ctx) {
    const policy = parseLandTrainPolicy(readFileSync(join(import.meta.dir, '../../../../graphs/policies/land-train.yaml'), 'utf8'));
    const cars: Car[] = [101, 102, 103].map(pr => ({ pr, head: String(pr).padStart(40, '0'), files: [`src/file${pr}.ts`], changedLines: 1, priorRefusals: 0, receipt: `green-${pr}` }));
    const reads = new Map<number, number>();
    const checks: number[][] = [], lands: number[] = [], receiptPrs: string[][] = [];
    const ports: TrainPorts = {
      async main() { return 'a'.repeat(40); },
      async build(_base, batch) { return { commit: String(batch.length).repeat(40), merged: [...batch], conflicts: [] }; },
      async check(_commit, _main, batch) { checks.push(batch.map(c => c.pr)); return { verdict: 'green', detail: 'green' }; },
      async verifyReceipt(car) { const n = (reads.get(car.pr) ?? 0) + 1; reads.set(car.pr, n); return car.pr === 102 && n >= 2 ? { why: 'PR unreadable' } : { reviewRequired: false, head: car.head }; },
      async land(car, receipt) { lands.push(car.pr); receiptPrs.push(Object.keys(receipt.prs)); return { landed: true, detail: 'landed' }; },
      ledger() {}, now: () => 1000000,
    };
    const result = await runLandTrain(cars, ports, policy, { root: join(ctx.universeRoot, 'train') });
    const actual = { lands, checks, receiptPrs, held: result.sentBack.map(x => x.pr) };
    const expected = { lands: [101, 103], checks: [[101, 102, 103], [101, 103]], receiptPrs: [['101', '103'], ['101', '103']], held: [102] };
    const pass = JSON.stringify(actual) === JSON.stringify(expected);
    ctx.recorder.event('done-when', { actual, expected, pass });
    return pass ? { ok: true } : { ok: false, diff: JSON.stringify(actual) };
  },
}];
