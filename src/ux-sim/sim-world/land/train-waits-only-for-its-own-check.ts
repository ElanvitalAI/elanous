// WAIT-ONLY-FOR-YOUR-OWN-CHECK: one car's check still runs. It waits on its own job, a car stacked on it waits too, and the others land.
// Real: the land-train graph and its body. Replaced: git, the check servers and the merge command.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runLandTrain, type TrainPorts } from '../../../land-graph/train/body.js';
import { parseLandTrainPolicy, type Car } from '../../../land-graph/train/plan.js';
import type { SimWorldScenario } from '../types.js';

async function ride(root: string, waits: Record<number, string>, second: 'green' | 'red' = 'green', prs = [101, 102, 103, 104]) {
  const policy = parseLandTrainPolicy(readFileSync(join(import.meta.dir, '../../../../graphs/policies/land-train.yaml'), 'utf8'));
  const cars: Car[] = prs.map(pr => ({ pr, head: String(pr).padStart(40, '0'), files: [`src/file${pr}.ts`], changedLines: 1, priorRefusals: 0, receipt: `green-${pr}`, ...(pr === 103 && prs.length === 4 && { stackParent: 102 }) }));
  const checks: number[][] = [], lands: number[] = [], rest: unknown[] = [];
  const ports: TrainPorts = {
    async main() { return 'a'.repeat(40); },
    async build(_base, batch) { return { commit: String(batch.length).repeat(40), merged: [...batch], conflicts: [] }; },
    async check(_commit, _main, batch) {
      checks.push(batch.map(c => c.pr));
      const mine = Object.fromEntries(batch.filter(c => waits[c.pr]).map(c => [c.pr, waits[c.pr]!]));
      if (Object.keys(mine).length) return { verdict: 'unmeasured', detail: 'queued', waiting: mine };
      return second === 'red' && batch.length ? { verdict: 'red', detail: `${batch[0]!.files![0]}(1,1): error TS2322: red`, failingFiles: [batch[0]!.files![0]!] } : { verdict: 'green', detail: 'green' };
    },
    async verifyReceipt(car) { return { reviewRequired: false, head: car.head }; },
    async land(car) { lands.push(car.pr); return { landed: true, detail: 'landed' }; },
    ledger(row) { if (row.event === 'train.rest-goes-on') rest.push(row.cars); }, now: () => 1000000,
  };
  const r = await runLandTrain(cars, ports, policy, { root });
  return { lands: lands.sort(), first: checks[0], next: checks[1], rest, back: Object.fromEntries(r.sentBack.map(x => [x.pr, (x.park as { jobKey?: string } | undefined)?.jobKey ?? 'none'])) };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TRAIN-WAITS-ONLY-FOR-ITS-OWN-CHECK', title: 'A car whose own check still runs waits; the others of its train land',
  async run(ctx) {
    const root = (n: string) => join(ctx.universeRoot, n);
    const one = await ride(root('one'), { 102: 'cheap-check-of-102' }), all = await ride(root('all'), { 101: 'a', 102: 'b', 104: 'd' }), red = await ride(root('red'), { 102: 'cheap-check-of-102' }, 'red');
    const five = await ride(root('five'), { 103: 'cheap-check-of-103' }, 'green', [101, 102, 103, 104, 105]);   // 12-24 04:38, five aboard
    const want = { lands: [101, 104], first: [101, 102, 103, 104], next: [101, 104], rest: [[101, 104]], back: { 102: 'cheap-check-of-102', 103: 'cheap-check-of-102' } };
    const pass = JSON.stringify(one) === JSON.stringify(want)
      && !all.lands.length && all.next === undefined && JSON.stringify(all.back) === JSON.stringify({ 101: 'a', 102: 'b', 103: 'b', 104: 'd' })   // everybody waits: nobody rides again
      && JSON.stringify([five.lands, five.back]) === JSON.stringify([[101, 102, 104, 105], { 103: 'cheap-check-of-103' }])
      && !red.lands.length;   // the rest is measured, not waved through
    ctx.recorder.event('done-when', { one, all, red, five, pass });
    return pass ? { ok: true } : { ok: false, diff: JSON.stringify({ one, all, red, five }) };
  },
}];
