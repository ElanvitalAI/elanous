// A fresh serve process can append to the previous process's ledger.
import { appendFileSync, readFileSync } from 'node:fs';
import { serveQueue } from '../../../land-graph/train/queue.js';
import { emptyTrainResult } from '../../../land-graph/train/body.js';
import { parseLandTrainPolicy } from '../../../land-graph/train/plan.js';

export const now = Date.parse('2026-12-19T06:00:00Z');
const arrivals = [65, 45, 35, 25, 15, 5];

if (import.meta.main) {
  const [file, start, end] = Bun.argv.slice(2);
  const policy = parseLandTrainPolicy(readFileSync(new URL('../../../../graphs/policies/land-train.yaml', import.meta.url), 'utf8'));
  for (let i = Number(start); i < Number(end); i++) {
    const pr = i + 1;
    let clock = now - arrivals[i]! * 60_000;
    let waiting = false;
    let arrived = false;
    const ledger = (row: Record<string, unknown>) =>
      appendFileSync(file!, JSON.stringify({ at: new Date(clock).toISOString(), ...row }) + '\n');
    const result = await serveQueue({
      now: () => clock, ledger,
      async greenIntake() {
        if (!arrived) {
          arrived = waiting = true;
          ledger({ event: 'train.green-intake', pr });
        }
        return undefined;
      },
      queue: {
        read: () => waiting ? [{ pr, note: 'green' }] : [],
        take(prs) { if (prs.includes(pr)) waiting = false; },
        requeue(lines) { if (lines.length) throw new Error('unexpected requeue'); },
      },
      async resolve(prs) {
        return { cars: prs.map(n => ({ pr: n, head: String(n).padStart(40, '0'), files: [n + '.ts'],
          changedLines: 1, priorRefusals: 0, receipt: 'green' })), skipped: [] };
      },
      async runTrain(cars) {
        clock += (i === 0 ? 15 : 1) * 60_000;
        return { ...emptyTrainResult(), status: 'done', landed: cars.map(c => ({ pr: c.pr, head: c.head, train: 1 })) };
      },
      wait: () => Bun.sleep(1), stop: () => arrived,
    }, policy);
    if (waiting || result.landed.join() !== String(pr)) throw new Error('arrival lost: ' + pr);
  }
}
