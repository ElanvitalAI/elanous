import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { emptyTrainResult } from '../../../land-graph/train/body.js';
import { trainDepartureLease } from '../../../land-graph/train/serve-fence.js';
import { parseLandTrainPolicy } from '../../../land-graph/train/plan.js';
import { serveQueue, type QueueLine } from '../../../land-graph/train/queue.js';
import type { SimWorldScenario } from '../types.js';

export async function observeServeFence(root: string) {
  const policy = parseLandTrainPolicy(readFileSync(new URL('../../../../graphs/policies/land-train.yaml', import.meta.url), 'utf8'));
  const queueFile = join(root, 'train.queue');
  const remaining = '2|waiting\n';
  const read = () => readFileSync(queueFile, 'utf8').trim().split('\n').filter(Boolean).map(line => {
    const [pr, note] = line.split('|');
    return { pr: Number(pr), note: note! };
  });
  const write = (rows: QueueLine[]) => writeFileSync(queueFile, rows.map(row => `${row.pr}|${row.note}\n`).join(''));
  const queue = {
    read,
    take: (prs: readonly number[]) => write(read().filter(row => !prs.includes(row.pr))),
    requeue: (rows: QueueLine[]) => write([...rows, ...read()]),
  };
  write([{ pr: 1, note: 'first train' }]);
  const events: Record<string, unknown>[] = [];
  const started: number[] = [];
  const finished: number[] = [];
  let holder = 'original';
  let finishFirst!: () => void;
  const firstTrain = new Promise<void>(resolve => { finishFirst = resolve; });
  const deps = {
    queue,
    departureLease: () => trainDepartureLease(() => ({
      record: { holder, generation: holder === 'original' ? 1 : 2, acquiredAt: 1, renewedAt: 1, ttlSeconds: 10 },
      expired: false,
      ageSeconds: 0,
    }), () => 'original'),
    async resolve(prs: readonly number[]) {
      return { cars: prs.map(pr => ({
        pr, head: 'a'.repeat(40), files: [`car-${pr}.ts`], changedLines: 1, priorRefusals: 0, receipt: 'green',
      })), skipped: [] };
    },
    async runTrain(cars: readonly { pr: number }[]) {
      const prs = cars.map(car => car.pr);
      started.push(...prs);
      if (prs.includes(1)) {
        writeFileSync(queueFile, remaining);
        holder = 'successor';
        await firstTrain;
      }
      finished.push(...prs);
      return { ...emptyTrainResult(), status: 'done' };
    },
    ledger: (event: Record<string, unknown>) => events.push(event),
    async wait() { finishFirst(); },
    stop: () => finished.includes(1),
  };
  await serveQueue(deps, policy);
  return { started, finished, remaining, queue: readFileSync(queueFile, 'utf8'), events };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TRAIN-SERVE-FENCE-SUPERVISORS',
  title: 'After HQ moves, the current train finishes and the next car stays queued',
  async run(ctx) {
    const result = await observeServeFence(ctx.universeRoot);
    const { started, finished, queue, remaining, events } = result;
    const fenced = events.some(row => row.event === 'train.serve-fenced' && row.holder === 'successor');
    ctx.recorder.event('train.serve-fence', { started, finished, queued: queue === remaining, fenced });
    return started.join() === '1' && finished.join() === '1' && queue === remaining && fenced
      ? { ok: true }
      : { ok: false, reason: 'departure-fence', diff: JSON.stringify(result) };
  },
}];
