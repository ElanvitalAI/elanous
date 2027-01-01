// The reported shared failure is a compile-time error in the worker simulation itself.
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const ID = 'GOAL-SHARED-RED-109BC8FBDC53C48EBB9D7E8D-PROOF';
const FILE = 'src/ux-sim/sim-world/worker/fleet-pool.ts';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: ID,
  title: 'Fleet pool scene type-checks without implicit any',
  async run(ctx) {
    const check = spawnSync(process.execPath, ['check', '--no-pretty', '--no-follow-imports', FILE], {
      cwd: resolve(import.meta.dir, '../../../..'), encoding: 'utf8',
    });
    const output = `${check.stdout ?? ''}\n${check.stderr ?? ''}`;
    if (check.error || check.status !== 0 || !output.includes('No type errors in 1 file') || output.includes('error TS')) {
      return simWorldFailure(`Fleet pool type check failed: status=${String(check.status)} error=${String(check.error)}\n${output}`, ID);
    }
    ctx.recorder.event('fleet-pool-typecheck', { file: FILE, status: check.status });
    return { ok: true };
  },
}];
