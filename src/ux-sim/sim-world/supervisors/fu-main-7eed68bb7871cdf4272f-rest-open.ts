import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const file = 'src/ux-sim/sim-world/supervisors/GOAL-AUTH-SELF-RELOGIN-ON-PROBE-FAIL-PROOF.test.ts';
const name = 'AUTH-SELF-RELOGIN-ON-PROBE-FAIL: grok/bridge-error';
const root = resolve(import.meta.dir, '../../../..');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FU-MAIN-7EED68BB7871CDF4272F-REST-OPEN',
  title: 'A failed auth bridge remains safe alongside the existing auth recovery cases',
  async run(ctx) {
    for (const [label, args, count] of [
      ['bridge-error', ['--test-name-pattern', `^${name}$`], 1],
      ['existing auth cases', [], 10],
    ] as const) {
      // source: src/ux-sim/sim-world/supervisors/goal-fu-main-fccec746b2fe4db5e756-proof.ts
      const result = spawnSync(process.execPath, ['test', file, ...args], { cwd: root, encoding: 'utf8', timeout: 120000 });
      const output = `${result.stdout ?? ''}\n${result.stderr ?? ''}`;
      const summary = output.match(/(?:^|\n)\s*(\d+) pass\s+(?:\d+ filtered out\s+)?0 fail\b/);
      ctx.recorder.event('auth-recovery.test', { label, status: result.status, summary: summary?.[0]?.trim() ?? null, error: result.error?.message ?? null });
      if (result.error || result.status !== 0 || !summary || Number(summary[1]) !== count)
        return simWorldFailure(`${label} did not pass`, output.slice(-4000));
    }
    return { ok: true };
  },
}];
