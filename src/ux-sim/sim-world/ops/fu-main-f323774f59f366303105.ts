// FU-MAIN-F323774F59F366303105 — Isolate ELANOUS_TRACK and ELANOUS_TRAIN_RUNNER in pr-cli.test.ts
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { stateDirSourceForChild } from '../../../instance/state-dir-source.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export function buildSimChildEnv(stateDir: string, parentEnv: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  return {
    ...parentEnv,
    ELANOUS_STATE_DIR: stateDir,
    ELANOUS_STATE_DIR_SOURCE: stateDirSourceForChild(stateDir, parentEnv),
    ELANOUS_TRACK: 'MISSION-sim-test',
    ELANOUS_TRAIN_RUNNER: '0',
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'FU-MAIN-F323774F59F366303105',
    title: 'Isolate ELANOUS_TRACK and ELANOUS_TRAIN_RUNNER in pr-cli.test.ts',
    async run(ctx) {
      const repoRoot = process.cwd();
      const stateDir = join(ctx.universeRoot, 'state');
      const result = spawnSync(
        'bun',
        [
          'test',
          'test/cli/pr-cli.test.ts',
          '-t',
          'does not print land-reason when no advisory was shown even if a reason is given',
        ],
        {
          cwd: repoRoot,
          encoding: 'utf8',
          env: buildSimChildEnv(stateDir),
          timeout: 30_000,
        },
      );
      const combined = `${result.stdout ?? ''}\n${result.stderr ?? ''}`;
      ctx.recorder.event('pr-cli-test', {
        status: result.status,
        passed: combined.includes('1 pass'),
        zeroFail: combined.includes('0 fail'),
      });
      if (result.status !== 0) {
        return simWorldFailure(
          `bun test exited ${result.status}: ${combined.slice(0, 400)}`,
          'pr-cli.test.ts failed under ELANOUS_TRACK=MISSION-sim-test',
        );
      }
      if (!combined.includes('1 pass') || !combined.includes('0 fail')) {
        return simWorldFailure(
          `expected 1 pass and 0 fail, got: ${combined.slice(0, 400)}`,
          'unexpected test summary output',
        );
      }
      return { ok: true };
    },
  },
];
