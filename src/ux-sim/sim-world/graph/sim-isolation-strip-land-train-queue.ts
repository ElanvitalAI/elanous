import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { simCli } from '../../in-process-cli.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SIM-ISOLATION-STRIP-LAND-TRAIN-QUEUE',
  title: 'Simulation CLI isolates the land train queue from its parent',
  async run(ctx) {
    const root = ctx.universeRoot;
    const sentinel = join(root, 'parent-queue');
    const explicit = join(root, 'child-queue');
    const wrapper = join(root, 'queue-env.ts');
    // Observe the actual pack environment before installing the CLI sentinel.
    const inherited = Object.keys(process.env).filter(key => key.startsWith('LAND_TRAIN_'));
    const previous = process.env.LAND_TRAIN_QUEUE;
    writeFileSync(sentinel, 'untouched');
    writeFileSync(wrapper, 'console.log(JSON.stringify({queue: process.env.LAND_TRAIN_QUEUE ?? null}));\n');
    const observed: unknown[] = [];
    try {
      process.env.LAND_TRAIN_QUEUE = sentinel;
      for (const mode of ['in-process', 'spawn'] as const) {
        for (const override of [undefined, explicit]) {
          let seen: string | undefined;
          const result = await simCli(['where'], {
            mode, ...(mode === 'spawn' ? { entrypoint: wrapper, injectTestFlag: false } : {}),
            ...(override ? { env: { LAND_TRAIN_QUEUE: override } } : {}),
            beforeParse: () => { seen = process.env.LAND_TRAIN_QUEUE; },
          });
          observed.push({ mode, override: !!override, exit: result.exitCode,
            matches: (mode === 'spawn' ? JSON.parse(result.stdout).queue : seen ?? null) === (override ?? null),
            restored: process.env.LAND_TRAIN_QUEUE === sentinel });
        }
      }
      const untouched = readFileSync(sentinel, 'utf8') === 'untouched';
      ctx.recorder.event('sim.land-queue-isolation', { inherited, observed, untouched });
      const ok = inherited.length === 0 && untouched && observed.every((x: any) => x.exit === 0 && x.matches && x.restored);
      return ok ? { ok: true } : { ok: false, diff: JSON.stringify({ inherited, observed, untouched }) };
    } finally {
      if (previous === undefined) delete process.env.LAND_TRAIN_QUEUE;
      else process.env.LAND_TRAIN_QUEUE = previous;
    }
  },
}];
