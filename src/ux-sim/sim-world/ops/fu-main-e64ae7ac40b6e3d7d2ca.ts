// FU-MAIN-E64AE7AC40B6E3D7D2CA — Verify ACP core-turn-bridge turn-end surface
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'FU-MAIN-E64AE7AC40B6E3D7D2CA',
    title: 'Resolve core-turn-bridge-turn-end test failures',
    async run(ctx) {
      const repoRoot = resolve(import.meta.dir, '../../../..');
      const test = spawnSync('bun', ['test', 'src/acp/core-turn-bridge-turn-end.test.ts'], {
        cwd: repoRoot,
        encoding: 'utf8',
        timeout: 60_000,
        env: { ...process.env, TMPDIR: ctx.universeRoot },
      });
      const output = `${test.stdout ?? ''}${test.stderr ?? ''}`;
      ctx.recorder.event('core-turn-bridge-turn-end.test', { rc: test.status, output });
      const ok = test.status === 0 && output.includes('9 pass') && output.includes('0 fail');
      ctx.recorder.event('simkit.metric', { tasks: 1, completed: ok ? 1 : 0 });
      if (!ok) return simWorldFailure(output, 'core-turn-bridge-turn-end.test.ts failed');
      return { ok: true };
    },
  },
];
