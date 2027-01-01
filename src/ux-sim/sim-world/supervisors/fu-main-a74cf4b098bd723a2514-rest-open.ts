import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const repo = resolve(import.meta.dir, '../../../..');
const testFile = 'src/ux-sim/sim-world/desktop/atelier-panel-kinds-one-policy.sim.test.ts';
const targetName = 'panel policy scene exercises both doors across three seeds';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FU-MAIN-A74CF4B098BD723A2514-REST-OPEN',
  title: 'Atelier panel kinds one-policy scene passes across all three seeds on main',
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
    ctx.recorder.event('atelier-panel-kinds-one-policy-regression', {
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
