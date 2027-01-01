import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const repo = resolve(import.meta.dir, '../../../..');
const testFile = 'src/ux-sim/GOAL-LAND-REPAIR-62388-PROOF.sim.test.ts';
const targetName = 'placement doors record real hold observations on both engines';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FU-MAIN-0DBB55EC35600E68BB40-REST-OPEN',
  title: 'Placement doors record real hold observations on both engines on main',
  async run(ctx) {
    const result = spawnSync(
      process.execPath,
      ['test', testFile, '--test-name-pattern', `^${targetName}$`],
      {
        cwd: repo,
        encoding: 'utf8',
        timeout: 120_000,
      },
    );
    const output = `${result.stdout ?? ''}\n${result.stderr ?? ''}`;
    ctx.recorder.event('placement-doors-real-hold-observations-regression', {
      status: result.status,
      signal: result.signal,
      output,
    });
    if (
      result.error ||
      result.signal ||
      result.status !== 0 ||
      !/^\s*1 pass\s*$/m.test(output) ||
      !/^\s*0 fail\s*$/m.test(output)
    ) {
      return simWorldFailure(
        `${targetName} did not pass with 1 pass and 0 fail`,
        result.error?.message ?? output.slice(-2000),
      );
    }
    return { ok: true };
  },
}];
