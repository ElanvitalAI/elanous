import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { sceneChildTestEnv } from '../../simkit/scene-child-test.js';
import { conductorProof } from './GOAL-FU-MAIN-9C3FD6859AF49E8D7D0E-PROOF.js';
import type { SimWorldScenario } from '../types.js';

const cell = 'FU-MAIN-271A660824037D15552C';
const testFile = 'src/cli/land-graph-cli.test.ts';
const testName = 'same-head label change from gh re-judges a refused PR on the next tick';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-271A660824037D15552C-PROOF',
  title: 'A recovery test passes and its failed capsule is retried and harvested',
  async run(ctx) {
    // Exercise the regression through Bun's actual test entry point; do not accept an empty run.
    const result = spawnSync(process.execPath, ['test', testFile, '--test-name-pattern', testName], {
      cwd: resolve(import.meta.dir, '../../../..'), encoding: 'utf8', timeout: 120_000,
      env: sceneChildTestEnv() as NodeJS.ProcessEnv,
    });
    const output = `${result.stdout ?? ''}\n${result.stderr ?? ''}`;
    ctx.recorder.event('recovery-test', { testFile, testName, status: result.status, error: result.error?.message ?? null });
    if (result.error || result.status !== 0 || !/^\s*1 pass\s*$/m.test(output) || !/^\s*0 fail\s*$/m.test(output)) {
      return { ok: false, diff: `Named regression did not pass: ${result.error?.message ?? `exit ${result.status}`}\n${output}` };
    }
    // Inject failed and completed capsule events into the real conductor nodes, with only host and GH faked.
    const failure = await conductorProof(ctx.universeRoot, cell);
    if (failure) return { ok: false, diff: failure };
    ctx.recorder.event('failed-capsule-retried-and-open-pr-harvested', { cell, pr: 49232, state: 'OPEN' });
    return { ok: true };
  },
}];
