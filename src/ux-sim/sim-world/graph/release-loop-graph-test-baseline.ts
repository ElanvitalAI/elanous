import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'RELEASE-LOOP-GRAPH-TEST-BASELINE',
    title: 'Release graph fixtures pass all 59 focused tests',
    async run(ctx) {
      // The suite creates its fake git, bun and bash devices under tmpdir().
      // The mock PR caller must not inherit the launching mission's seat.
      const env = { ...process.env };
      delete env.ELANOUS_TRACK;
      delete env.ELANOUS_CONFIG_DIR;
      const run = spawnSync(process.execPath, ['test', 'scripts/release-loop/release-loop-graph.test.ts'], {
        cwd: join(import.meta.dir, '../../../..'),
        encoding: 'utf8',
        env: { ...env, TMPDIR: ctx.universeRoot, HOME: ctx.universeRoot, NO_COLOR: '1',
          ELANOUS_STATE_DIR: join(ctx.universeRoot, 'state'), ELANOUS_STATE_DIR_SOURCE: 'explicit' },
      });
      const output = run.stderr + run.stdout;
      const pass = Number(/^\s*(\d+) pass\s*$/m.exec(output)?.[1]);
      const fail = Number(/^\s*(\d+) fail\s*$/m.exec(output)?.[1]);
      ctx.recorder.event('release-graph-suite', { exitCode: run.status, pass, fail });
      if (run.status !== 0 || pass !== 59 || fail !== 0) {
        const failure = output.match(/^\(fail\).*$/m)?.[0] ?? output.trim().split('\n').at(-1);
        return { ok: false, diff: `Expected exit 0, 59 pass, 0 fail. Got exit ${run.status}, ${pass} pass, ${fail} fail. ${run.error?.message ?? failure}` };
      }
      return { ok: true };
    },
  },
];
