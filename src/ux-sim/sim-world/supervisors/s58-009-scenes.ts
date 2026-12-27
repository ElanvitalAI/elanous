import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { readGraphRun } from '../../../graph-runner/runner.js';
import { budget, withTickBudget } from '../../../kit/tick-clock/index.js';
import { watchWorld } from './verb-watch-live-caller.js';
import { simWorldFailure, type SimWorldScenario, type SimWorldScenarioContext } from '../types.js';

const ids = ['VERB-WATCH-TICK-ENTRY', 'VERB-WATCH-STALE-MARKER', 'VERB-WATCH-HUNG-TICK', 'VERB-WATCH-RUN-ID'] as const;

async function walk(id: typeof ids[number], ctx: SimWorldScenarioContext) {
  const root = join(ctx.universeRoot, id);
  const w = watchWorld(root);
  if (id === 'VERB-WATCH-TICK-ENTRY') {
    const live = w.receipt(await w.tick());
    const before = w.runs();
    w.memory.setLevel('shadow', 'sim', 'verify exclusion');
    const shadow = await w.tick();
    const after = w.runs();
    if (!live.met || live.outcome !== 'done' || shadow.level !== 'shadow' || shadow.verbWatch || before.length !== 1 || after.length !== 1)
      throw new Error('Expected one live watch run and no shadow run');
  } else if (id === 'VERB-WATCH-STALE-MARKER') {
    const first = w.receipt(await w.tick());
    const second = w.receipt(await w.tick(() => { throw new Error('observation stalled'); }));
    if (!first.met || first.outcome !== 'done' || second.met || second.outcome !== 'failed')
      throw new Error('Expected a completed watch followed by a failed watch for the same card');
  } else if (id === 'VERB-WATCH-HUNG-TICK') {
    let release!: () => void;
    const pending = new Promise<void>(resolve => { release = resolve; });
    let entered = false;
    const result = withTickBudget(budget('wall', { wall: 1 }), () => w.tick(async () => {
      entered = true;
      await pending;
      return w.observation;
    }));
    let failed = false;
    try {
      const end = Date.now() + 7000;
      while (Date.now() < end) {
        const dir = join(root, 'graph-runs', 'verb-watch');
        if (existsSync(dir)) {
          for (const file of readdirSync(dir).filter(f => f.endsWith('.json'))) {
            if (readGraphRun('verb-watch', file.slice(0, -5), root).status === 'failed') failed = true;
          }
        }
        if (failed) break;
        await Bun.sleep(20);
      }
    } finally {
      release();
    }
    const report = await result;
    const receipt = w.receipt(report);
    if (!entered || !failed || receipt.met || receipt.outcome !== 'failed' || w.runs().length !== 1)
      throw new Error('Expected a failed watch before the pending tick completed, retained after release');
  } else {
    const report = await w.tick();
    const receipt = w.receipt(report);
    const files = w.runs();
    if (!receipt.met || files.length !== 1 || !files.includes(`${receipt.runId}.json`))
      throw new Error('Expected the returned watch ID to name its actual run record');
  }
  ctx.recorder.event('watch-scene', { id, result: 'passed' });
}

function scenario(id: typeof ids[number] | 'S58-009-SCENES'): SimWorldScenario {
  return {
    id,
    title: 'Supervisor watch records the tick outcome',
    async run(ctx) {
      try {
        for (const item of id === 'S58-009-SCENES' ? ids : [id]) await walk(item, ctx);
        return { ok: true };
      } catch (error) {
        return simWorldFailure(`Expected ${id} to pass; observed ${String(error).replaceAll(ctx.universeRoot, "<universe>")}`, 'Supervisor watch evidence differs');
      }
    },
  };
}
export const simWorldScenarios: readonly SimWorldScenario[] = [...ids, 'S58-009-SCENES' as const].map(scenario);
