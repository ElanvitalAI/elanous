import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { runFedKpiCli } from '../../../fed-state/fed-cli.js';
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
    // C1: the real KPI line carries a verdict even when this mixed sample is not diagnostic.
    if (!ready?.line.includes('supply verdict: unmeasured'))
      return simWorldFailure(`C1 mixed train supply verdict expected unmeasured, observed ${ready?.line ?? 'no line'}.`);

    // E1: compare the two sides of the one-car/multiple-car boundary with sufficient samples.
    const fixture = (sizes: number[]) => sizes.flatMap((size, i) => {
      const at = new Date(now.getTime() - (350 - i * 10) * 60_000).toISOString();
      const done = new Date(Date.parse(at) + 4 * 60_000).toISOString();
      const prs = Array.from({ length: size }, (_, j) => i * 10 + j + 1);
      return [...prs.map(pr => ({ at, event: 'train.green-intake', pr })),
        { at, event: 'train.take', prs }, ...prs.map(pr => ({ at: done, event: 'train.landed', pr })), { at: done, event: 'train.serve-done', cars: prs }];
    }).map(row => JSON.stringify(row)).join('\n') + '\n';
    const singleFile = join(ctx.universeRoot, 'single.jsonl');
    const multiFile = join(ctx.universeRoot, 'multi.jsonl');
    writeFileSync(singleFile, fixture(Array(35).fill(1)));
    writeFileSync(multiFile, fixture(Array(35).fill(2)));
    const single = trainBundleLine(now, 6, singleFile)?.line;
    if (!single?.includes('supply verdict: supply starvation'))
      return simWorldFailure(`E1 one-car supply verdict expected supply starvation, observed ${single ?? 'no line'}.`);
    const multi = trainBundleLine(now, 6, multiFile)?.line;
    if (!multi?.includes('supply verdict: normal supply'))
      return simWorldFailure(`E1 multi-car supply verdict expected normal supply, observed ${multi ?? 'no line'}.`);

    // U1: feed the same 35 consecutive one-car runs through the shipped fed KPI entry point.
    const dir = join(ctx.universeRoot, 'land-graph');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'train.jsonl'), fixture(Array(35).fill(1)));
    const previous = getElanousConfigDirOverride();
    const source = getElanousConfigDirOverrideSource();
    let output = ''; let code = -1;
    try {
      setElanousConfigDir(ctx.universeRoot, 'flag');
      code = await runFedKpiCli({ window: '6h' }, { now: () => now, observeIdle: async () => null, print: text => { output = text; } });
    } finally {
      if (previous) setElanousConfigDir(previous, source); else resetElanousConfigDir();
    }
    const actual = output.split('\n').find(line => line.startsWith('land train:'));
    if (code !== 0 || !actual?.includes('takes 35') || !actual.includes('supply verdict: supply starvation'))
      return simWorldFailure(`U1 fed kpi expected 35 takes and supply starvation, observed exit ${code} and ${actual ?? 'no land train line'}.`);
    return { ok: true };
  },
}];
