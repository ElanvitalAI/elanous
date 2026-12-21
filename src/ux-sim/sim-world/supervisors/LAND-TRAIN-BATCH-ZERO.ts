import { appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { trainBundleLine } from '../../../fed-state/fed-cli.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LAND-TRAIN-BATCH-ZERO',
  title: 'Land train flow distinguishes insufficient samples from completed batches',
  async run(ctx) {
    const file = join(ctx.universeRoot, 'train.jsonl');
    const now = new Date('2026-12-19T06:00:00Z');
    const emit = (minutesAgo: number, event: string, data: object) => {
      const at = new Date(now.getTime() - minutesAgo * 60_000).toISOString();
      appendFileSync(file, JSON.stringify({ at, event, ...data }) + '\n');
    };
    const ride = (start: number, end: number, prs: number[]) => {
      for (const pr of prs) emit(start, 'train.green-intake', { pr });
      emit(start, 'train.take', { prs });
      emit(end, 'train.serve-done', { cars: prs });
    };

    // The first ride contributes five busy minutes but no starts to the hour.
    ride(65, 55, [1]);
    ride(50, 40, [2]);
    ride(35, 25, [3, 4]);
    const early = trainBundleLine(now, 1, file);
    ctx.recorder.event('train.insufficient', { line: early?.line });
    if (!early?.line.endsWith('takes 2 · cars per take 1.5 · one-car takes 50% · green intake 3/h · train idle 58% · insufficient-sample 2<3')
      || early.line.includes('sample ok'))
      return simWorldFailure(String(early?.line), 'Two in-window takes must remain insufficient');

    // Five more busy minutes bring the total to 30 of 60 at the policy threshold.
    ride(10, 5, [5]);
    const ready = trainBundleLine(now, 1, file);
    ctx.recorder.event('train.ready', { line: ready?.line, flow: ready?.kpi.flow });
    if (!ready?.line.endsWith('takes 3 · cars per take 1.33 · one-car takes 67% · green intake 4/h · train idle 50% · sample ok')
      || ready.line.includes('insufficient-sample'))
      return simWorldFailure(String(ready?.line), 'Three takes must report four arrivals and half an hour idle');
    return { ok: true };
  },
}];
