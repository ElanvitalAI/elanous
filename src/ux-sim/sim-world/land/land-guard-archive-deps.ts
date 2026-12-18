// Compose the real archive/guard scratch-repo scene and train graph with the focused archive ratchet.
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { simWorldScenarios as guardScenes } from './land-run-stale-base-revert-rc128.js';
import { simWorldScenarios as trainScenes } from './land-train-v2.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LAND-GUARD-ARCHIVE-DEPS',
  title: 'Landing guard archive dependencies and train recovery',
  async run(ctx) {
    const guard = guardScenes.find(s => s.id === 'LAND-RUN-STALE-BASE-REVERT-RC128');
    const train = trainScenes.find(s => s.id === 'LAND-TRAIN-V2-SPECULATIVE-KEPT');
    if (!guard || !train) return simWorldFailure('Required scenarios missing');
    const guardResult = await guard.run(ctx);
    ctx.recorder.event('archive-guard', { result: guardResult });
    if (!guardResult.ok) return guardResult;

    const test = spawnSync('bun', ['test', 'src/land-guard/archive-deps.test.ts'], {
      cwd: resolve(import.meta.dir, '../../../..'), encoding: 'utf8',
      env: { ...process.env, TMPDIR: ctx.universeRoot },
    });
    const output = test.stdout + test.stderr;
    ctx.recorder.event('archive-ratchet', { rc: test.status, output });
    if (test.status !== 0 || !output.includes('3 pass') || !output.includes('0 fail'))
      return simWorldFailure(output, 'Archive dependency ratchet failed');

    // This real train graph scenario checks that all 12 cars land in two trains and
    // the later four are built on the first eight landed changes, using literal IDs.
    const trainResult = await train.run(ctx);
    ctx.recorder.event('train-resumption', { result: trainResult });
    return trainResult;
  },
}];
