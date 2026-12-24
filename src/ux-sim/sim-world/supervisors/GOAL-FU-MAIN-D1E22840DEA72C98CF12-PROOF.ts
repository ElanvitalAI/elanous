import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import type { SimWorldScenario } from '../types.js';

const repoRoot = resolve(import.meta.dir, '../../../..');
const file = 'src/ux-sim/sim-world/fleet/subagent-code-member.test.ts';
const name = 'subagent CODE member push-red-gone';

export function isNamedTestPass(status: number | null, output: string): boolean {
  return status === 0 && /^\s*1 pass\s*$/m.test(output) && /^\s*0 fail\s*$/m.test(output)
    && /^Ran 1 test across 1 file\./m.test(output);
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-D1E22840DEA72C98CF12-PROOF',
  title: 'Run the named push-red-gone regression',
  async run(ctx) {
    const run = spawnSync(process.execPath, ['test', file, '--test-name-pattern', `^${name}$`],
      { cwd: repoRoot, encoding: 'utf8', timeout: 60_000 });
    const output = `${run.stdout ?? ''}\n${run.stderr ?? ''}`;
    ctx.recorder.event('regression.named-test', { file, name, status: run.status, output, mutation: 'not-measured: no repair was made' });
    if (run.error || !isNamedTestPass(run.status, output))
      return { ok: false, diff: `Named regression did not pass: ${run.error?.message ?? `exit ${run.status}`}\n${output}` };
    return { ok: true };
  },
}];
