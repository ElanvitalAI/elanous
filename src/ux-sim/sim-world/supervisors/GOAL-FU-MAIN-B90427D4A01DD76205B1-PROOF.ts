import { deepStrictEqual } from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { simWorldScenarios as decomposeScenarios } from '../worker/fleet-decompose.js';
import type { SimWorldScenario } from '../types.js';

const EXPECTED_IDS = [
  'GOAL-RUBRIC-ATOMIC-MULTI-MODULE',
  'DECOMPOSE-BIG-FIVE',
  'DECOMPOSE-CYCLE-REPLAN',
  'DECOMPOSE-TINY-UNTOUCHED',
  'DECOMPOSE-NEEDS-DESIGN',
  'DECOMPOSE-INDIVISIBLE',
  'DECOMPOSE-BOARD-UNREGISTERED',
  'DECOMPOSE-GRAPH-CHILD-PR',
  'DECOMPOSE-SUBCELL-FAILS-TWICE',
  'DECOMPOSE-NEW-FILE-GOAL-LAUNCHES',
  'DECOMPOSE-SMALL-SKIPS',
  'DECOMPOSE-BIG-NEW-FILES-SPLIT',
  'DECOMPOSE-BATCH-SIXTEEN',
] as const;

function seeded(seed: number): () => number {
  let x = (seed * 2654435761) >>> 0;
  return () => {
    x ^= x << 13;
    x >>>= 0;
    x ^= x >> 17;
    x >>>= 0;
    x ^= x << 5;
    x >>>= 0;
    return x / 4294967296;
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-FU-MAIN-B90427D4A01DD76205B1-PROOF',
    title: 'FLEET-GOAL-AUTO-DECOMPOSE seed 1 passes all 13 scenes and catches the pre-fix bigNewFilesSplitScene regression',
    async run(ctx) {
      // C1 / U1: Run the real FLEET-GOAL-AUTO-DECOMPOSE scenarios at seed 1.
      const results: Record<string, unknown> = {};
      for (const scene of decomposeScenarios) {
        results[scene.id] = await scene.run({
          world: 'worker',
          scenarioId: scene.id,
          seed: 1,
          engine: ctx.engine,
          universeRoot: ctx.universeRoot,
          random: seeded(1),
          device: () => {
            throw new Error('no devices in this pack');
          },
        } as never);
      }
      ctx.recorder.event('fleet-decompose.seed1', {
        engine: ctx.engine,
        count: decomposeScenarios.length,
        bigNewFilesSplit: results['DECOMPOSE-BIG-NEW-FILES-SPLIT'],
      });
      deepStrictEqual(
        decomposeScenarios.map((s) => s.id),
        [...EXPECTED_IDS],
        'scenario IDs mismatch',
      );
      deepStrictEqual(
        results,
        Object.fromEntries(EXPECTED_IDS.map((id) => [id, { ok: true }])),
        'seed 1 results mismatch',
      );

      // E1: Revert the 0fd2c75e2d7fd18daf8007f7600ef512332886da repair in an isolated copy
      // and verify the pinned seed-1 test in fleet-decompose.sim.test.ts fails again.
      const srcRoot = resolve(import.meta.dir, '../../..');
      const workerDir = resolve(import.meta.dir, '../worker');
      const origDecompose = readFileSync(join(workerDir, 'fleet-decompose.ts'), 'utf8');
      const origTest = readFileSync(join(workerDir, 'fleet-decompose.sim.test.ts'), 'utf8');

      const fixedFilesLine =
        "  const files = ['src/sim/browser/a.ts', 'src/sim/browser/b.ts', 'src/sim/browser/c.ts', 'src/sim/browser/d.ts'];";
      const brokenFilesLine =
        "  const files = ['src/sim/browser/a.ts', 'src/sim/browser/a.sim.test.ts', 'src/sim/browser/b.ts', 'src/sim/browser/b.sim.test.ts'];";
      const fixedPlanLine =
        "  const plan = { subcells: [sub('BSIM-PAIR-1', files.slice(0, 2)), sub('BSIM-PAIR-2', files.slice(2), ['BSIM-PAIR-1'])] };";
      const brokenPlanLine =
        "  const plan = { subcells: [sub('BSIM-PAIR-1', files.slice(0, 2)), sub('BSIM-PAIR-2', ['src/sim/browser/b.ts', 'src/sim/browser/c.ts'], ['BSIM-PAIR-1'])] };";

      deepStrictEqual(origDecompose.split(fixedFilesLine).length, 2, 'fixedFilesLine marker not unique');
      deepStrictEqual(origDecompose.split(fixedPlanLine).length, 2, 'fixedPlanLine marker not unique');

      const mutantDecompose = origDecompose
        .replace(fixedFilesLine, brokenFilesLine)
        .replace(fixedPlanLine, brokenPlanLine)
        .replaceAll("from '../../../", `from '${srcRoot}/`)
        .replaceAll("from '../types.js'", `from '${resolve(import.meta.dir, '../types.js')}'`);

      const mutantDecomposePath = join(ctx.universeRoot, 'fleet-decompose.ts');
      writeFileSync(mutantDecomposePath, mutantDecompose);

      const mutantTest = origTest
        .replace("from 'yaml'", `from '${import.meta.resolve('yaml')}'`)
        .replace("from '../expect-load.js'", `from '${resolve(import.meta.dir, '../expect-load.js')}'`)
        .replace("from './fleet-decompose.js'", `from '${mutantDecomposePath}'`);
      const mutantTestPath = join(ctx.universeRoot, 'fleet-decompose.sim.test.ts');
      writeFileSync(mutantTestPath, mutantTest);

      const check = spawnSync(
        process.execPath,
        ['test', mutantTestPath, '--test-name-pattern', 'seed 1: all thirteen scenes green'],
        {
          encoding: 'utf8',
          timeout: 60_000,
          env: { ...process.env, TMPDIR: ctx.universeRoot },
        },
      );
      const output = `${check.stdout ?? ''}\n${check.stderr ?? ''}`;
      ctx.recorder.event('fleet-decompose.disabling-mutation', {
        status: check.status,
        signal: check.signal,
        error: check.error?.message,
        hasFailure: output.includes('DECOMPOSE-BIG-NEW-FILES-SPLIT'),
      });
      deepStrictEqual(check.status, 1, `expected mutant test to fail (status 1), got ${check.status}: ${output.slice(0, 400)}`);
      deepStrictEqual(output.includes('DECOMPOSE-BIG-NEW-FILES-SPLIT'), true, `expected failure output to name DECOMPOSE-BIG-NEW-FILES-SPLIT, got: ${output.replace(/\s+/g, ' ').slice(0, 600)}`);
      deepStrictEqual(output.includes('"ok": false') || output.includes('ok: false'), true, 'expected failure output to show ok: false');

      return { ok: true };
    },
  },
];
