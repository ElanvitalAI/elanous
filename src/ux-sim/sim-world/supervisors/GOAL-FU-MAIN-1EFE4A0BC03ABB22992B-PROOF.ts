import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const id = 'GOAL-FU-MAIN-1EFE4A0BC03ABB22992B-PROOF';
const root = resolve(import.meta.dir, '../../../..');
const testName = 'real origin build reports flow through federation into per-host older-seat counts';

export function passed(status: number | null, output: string): boolean {
  return status === 0 && /^\s*[1-9]\d* pass\s*$/m.test(output) && /^\s*0 fail\s*$/m.test(output);
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id,
  title: 'Recovery: the recorded scene and the actual named test run green',
  async run(ctx) {
    const runs = [
      ['test', 'src/ux-sim/sim-world/supervisors/RAIL-UPDATE-ALL-TIMEOUT.sim.test.ts'],
      ['test', 'src/els/update-all-origin.integration.test.ts', '--test-name-pattern', testName],
    ];
    for (const args of runs) {
      const run = spawnSync(process.execPath, args, { cwd: root, encoding: 'utf8', timeout: 120_000 });
      const output = `${run.stdout ?? ''}\n${run.stderr ?? ''}`;
      if (!passed(run.status, output)) return simWorldFailure(`exit=${run.status}; error=${run.error?.message ?? 'none'}\n${output.slice(-5000)}`, `${id}: test failed or did not run`);
      ctx.recorder.event('recovery.test-green', { file: args[1], output: output.slice(-500) });
    }
    return { ok: true };
  },
}];
