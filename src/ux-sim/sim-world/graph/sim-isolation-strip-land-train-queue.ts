import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { landTrainQueuePath } from '../../../land-graph/train/queue.js';
import { simCli } from '../../in-process-cli.js';
import { runSimWorlds } from '../kernel.js';
import { reviewPathProbes } from '../judge/p0-review-autofire.js';
import type { SimWorldScenario, SimWorldScenarioContext } from '../scenario.js';

async function checkAutofire(ctx: SimWorldScenarioContext) {
  const prior = new Map(reviewPathProbes.map(key => [key, process.env[key]]));
  const longDir = join(ctx.universeRoot, ...Array(3).fill('segment'.repeat(16)));
  mkdirSync(longDir, { recursive: true });
  try {
    for (const input of ['path', 'empty', 'long']) {
      const queue = join(input === 'long' ? longDir : ctx.universeRoot, input + '.queue');
      writeFileSync(queue, 'original operator queue\n');
      const before = readFileSync(queue);
      const value = input === 'empty' ? '' : queue;
      for (const key of reviewPathProbes) process.env[key] = value;
      const result = await runSimWorlds({
        worldId: 'judge', only: 'P0-REVIEW-AUTOFIRE', engine: ctx.engine, seed: ctx.seed,
        isolate: 'inline', stateRoot: ctx.universeRoot, runId: 'autofire-' + input, expectBaseFile: null,
        env: { LAND_TRAIN_QUEUE_LOCK: value },
      });
      const row = result.scenarios[0];
      const untouched = before.equals(readFileSync(queue));
      const restored = reviewPathProbes.every(key => process.env[key] === value);
      const observation = { input, untouched, restored, verdict: row?.verdict, diff: row?.diffFirstLine };
      ctx.recorder.event('sim.autofire-queue', observation);
      if (!untouched || !restored || !result.ok || result.scenarios.length !== 1 || row?.verdict !== 'pass')
        return JSON.stringify(observation);
    }
  } finally {
    for (const [key, value] of prior) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SIM-ISOLATION-STRIP-LAND-TRAIN-QUEUE',
  title: 'Simulation CLI isolates the land train queue from its parent',
  async run(ctx) {
    // Capture the kernel boundary before the CLI fixtures replace the parent environment.
    const inherited = Object.keys(process.env).filter(key => key.startsWith('LAND_TRAIN_')).sort();
    const failure = await checkAutofire(ctx);
    if (failure) return { ok: false, diff: failure };
    const root = ctx.universeRoot;
    const sentinel = join(root, 'parent-queue');
    const wrapper = join(root, 'queue-env.ts');
    const previous = { queue: process.env.LAND_TRAIN_QUEUE, lock: process.env.LAND_TRAIN_QUEUE_LOCK };
    const marker = 'original parent queue\n';
    writeFileSync(sentinel, marker);
    const queueModule = new URL('../../../land-graph/train/queue.ts', import.meta.url).href;
    writeFileSync(wrapper, `import { mkdirSync, writeFileSync } from 'node:fs';\nimport { dirname } from 'node:path';\nimport { landTrainQueuePath } from ${JSON.stringify(queueModule)};\nconst path = landTrainQueuePath(process.env.SIM_QUEUE_STATE_ROOT);\nif ((process.env.LAND_TRAIN_QUEUE?.length ?? 0) < 4096) { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, 'simulation write'); }\nconsole.log(JSON.stringify({ queue: process.env.LAND_TRAIN_QUEUE ?? null, lock: process.env.LAND_TRAIN_QUEUE_LOCK ?? null, path }));\n`);
    const observed: Array<{ mode: string; input: string; exit: number; isolated: boolean; restored: boolean; untouched: boolean }> = [];
    try {
      for (const [input, queue] of [['path', sentinel], ['empty', ''], ['long', 'x'.repeat(8192)]] as const) {
        process.env.LAND_TRAIN_QUEUE = queue;
        process.env.LAND_TRAIN_QUEUE_LOCK = `${sentinel}.lock`;
        for (const mode of ['in-process', 'spawn'] as const) {
          const stateRoot = join(root, `child-${input}-${mode}`);
          let seen: { queue: string | null; lock: string | null; path: string } | undefined;
          const result = await simCli(['where'], {
            mode, stateRoot, env: { SIM_QUEUE_STATE_ROOT: stateRoot },
            ...(mode === 'spawn' ? { entrypoint: wrapper, injectTestFlag: false } : {}),
            beforeParse: () => {
              const path = landTrainQueuePath(stateRoot);
              seen = { queue: process.env.LAND_TRAIN_QUEUE ?? null, lock: process.env.LAND_TRAIN_QUEUE_LOCK ?? null, path };
              if ((process.env.LAND_TRAIN_QUEUE?.length ?? 0) < 4096) {
                mkdirSync(dirname(path), { recursive: true });
                writeFileSync(path, 'simulation write');
              }
            },
          });
          if (mode === 'spawn' && result.exitCode === 0) seen = JSON.parse(result.stdout);
          observed.push({ mode, input, exit: result.exitCode,
            isolated: seen?.queue === null && seen?.lock === null && (queue === '' ? seen?.path === landTrainQueuePath(stateRoot, { NODE_ENV: 'test', LAND_TRAIN_QUEUE: '' }) : seen?.path !== queue),
            restored: process.env.LAND_TRAIN_QUEUE === queue && process.env.LAND_TRAIN_QUEUE_LOCK === `${sentinel}.lock`,
            untouched: readFileSync(sentinel, 'utf8') === marker });
          // Reset the synthetic parent only after checking it, so a mutant cannot poison later cases.
          writeFileSync(sentinel, marker);
        }
      }
      // Explicit child overrides remain supported; stripping applies only to inherited values.
      process.env.LAND_TRAIN_QUEUE = sentinel;
      for (const mode of ['in-process', 'spawn'] as const) {
        const stateRoot = join(root, `child-override-${mode}`);
        const explicit = join(stateRoot, 'explicit-queue');
        let seen: string | undefined;
        const result = await simCli(['where'], {
          mode, stateRoot, env: { SIM_QUEUE_STATE_ROOT: stateRoot, LAND_TRAIN_QUEUE: explicit },
          ...(mode === 'spawn' ? { entrypoint: wrapper, injectTestFlag: false } : {}),
          beforeParse: () => { seen = process.env.LAND_TRAIN_QUEUE; },
        });
        if (mode === 'spawn' && result.exitCode === 0) seen = JSON.parse(result.stdout).queue;
        observed.push({ mode, input: 'override', exit: result.exitCode, isolated: seen === explicit,
          restored: process.env.LAND_TRAIN_QUEUE === sentinel && process.env.LAND_TRAIN_QUEUE_LOCK === `${sentinel}.lock`,
          untouched: readFileSync(sentinel, 'utf8') === marker });
      }
      ctx.recorder.event('sim.land-queue-isolation', { inherited, observed });
      const bad = observed.filter(x => x.exit !== 0 || !x.isolated || !x.restored || !x.untouched);
      if (inherited.length || bad.length) return { ok: false, diff: `expected no inherited LAND_TRAIN_ keys and isolated, restored, untouched CLI runs; observed ${JSON.stringify({ inherited, bad })}` };
      const ok = inherited.length === 0 && observed.every((x) => x.exit === 0 && x.isolated && x.restored && x.untouched);
      return ok ? { ok: true } : { ok: false, diff: JSON.stringify({ inherited, observed }) };
    } finally {
      if (previous.queue === undefined) delete process.env.LAND_TRAIN_QUEUE;
      else process.env.LAND_TRAIN_QUEUE = previous.queue;
      if (previous.lock === undefined) delete process.env.LAND_TRAIN_QUEUE_LOCK;
      else process.env.LAND_TRAIN_QUEUE_LOCK = previous.lock;
    }
  },
}];
