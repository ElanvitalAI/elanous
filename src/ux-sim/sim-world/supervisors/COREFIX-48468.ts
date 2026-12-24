import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';
import { simCli } from '../../in-process-cli.js';
import type { SimWorldScenario } from '../scenario.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-48468',
  title: 'Concurrent queue reader survives inline simulation',
  async run(ctx) {
    const queue = join(ctx.universeRoot, 'operator-queue');
    const marker = 'operator queue bytes\n';
    writeFileSync(queue, marker);
    const previous = process.env.LAND_TRAIN_QUEUE;
    process.env.LAND_TRAIN_QUEUE = queue;
    const observed: (string | undefined)[] = [];
    const timer = setInterval(() => observed.push(process.env.LAND_TRAIN_QUEUE), 1);
    try {
      const pending = runSimWorlds({ worldId: 'judge', only: 'P0-REVIEW-AUTOFIRE', engine: ctx.engine,
        seed: ctx.seed, isolate: 'inline', stateRoot: ctx.universeRoot, runId: 'corefix-review', expectBaseFile: null });
      for (let i = 0; i < 50; i++) { await Promise.resolve(); observed.push(process.env.LAND_TRAIN_QUEUE); }
      const result = await pending;
      const failures: string[] = [];
      if (!observed.length || observed.some(value => value !== queue))
        failures.push(`C1: expected concurrent LAND_TRAIN_QUEUE ${queue}, observed ${JSON.stringify(observed)}`);
      observed.length = 0;
      const pendingCli = simCli(['where', '--json']);
      for (let i = 0; i < 50; i++) { await Promise.resolve(); observed.push(process.env.LAND_TRAIN_QUEUE); }
      const cli = await pendingCli;
      if (!observed.length || observed.some(value => value !== queue))
        failures.push(`CLI: expected concurrent LAND_TRAIN_QUEUE ${queue}, observed ${JSON.stringify(observed)}`);
      if (cli.exitCode !== 0) failures.push(`CLI: expected exit 0, observed ${cli.exitCode}`);
      const bytes = readFileSync(queue, 'utf8');
      if (bytes !== marker) failures.push(`E1: expected queue bytes ${JSON.stringify(marker)}, observed ${JSON.stringify(bytes)}`);
      if (!result.ok || result.scenarios[0]?.actual !== 'pass' || process.env.LAND_TRAIN_QUEUE !== queue)
        failures.push(`U1: expected review pass and restored queue ${queue}, observed ${JSON.stringify({ok: result.ok, row: result.scenarios[0], queue: process.env.LAND_TRAIN_QUEUE})}`);
      return failures.length ? { ok: false, diff: failures.join('\u2028') } : { ok: true };
    } finally {
      clearInterval(timer);
      if (previous === undefined) delete process.env.LAND_TRAIN_QUEUE;
      else process.env.LAND_TRAIN_QUEUE = previous;
    }
  },
}];
