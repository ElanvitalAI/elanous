import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SHARED-RED-6B5978DB0770B5234A09D86E-PROOF',
  title: 'Review relay fixture satisfies ProcessEnv',
  async run(ctx) {
    const root = resolve(import.meta.dir, '../../../..');
    const result = spawnSync(resolve(root, 'node_modules/.bin/tsgo'), [
      '--ignoreConfig', '--noEmit', '--strict', '--target', 'ES2022', '--module', 'ESNext',
      '--moduleResolution', 'bundler', '--esModuleInterop', '--skipLibCheck', '--types', 'bun-types',
      'types/next-process-env-mirror.d.ts', 'src/ux-sim/sim-world/supervisors/review-relay-on-permanent.ts',
    ], { cwd: root, encoding: 'utf8', timeout: 240_000 });
    ctx.recorder.event('review-relay.typecheck', { status: result.status, stdout: result.stdout, stderr: result.stderr });
    if (result.error || result.status !== 0) return simWorldFailure('review relay typecheck failed', result.error?.message ?? `${result.stdout}\n${result.stderr}`);
    return { ok: true };
  },
}];
