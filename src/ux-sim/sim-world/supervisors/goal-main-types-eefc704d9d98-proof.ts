// GOAL-MAIN-TYPES-EEFC704D9D98-PROOF — Verify zero semantic diagnostics in traffic-transition.test.ts and desktop-feed-publish.sim.test.ts
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const TARGETS = [
  'scripts/release-loop/traffic-transition.test.ts',
  'scripts/release-loop/desktop-feed-publish.sim.test.ts',
] as const;

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-MAIN-TYPES-EEFC704D9D98-PROOF',
    title: 'Verify zero semantic diagnostics in traffic-transition.test.ts and desktop-feed-publish.sim.test.ts',
    async run(ctx) {
      const repoRoot = resolve(import.meta.dir, '../../../..');
      const tsgo = resolve(repoRoot, 'node_modules/.bin/tsgo');
      const res = spawnSync(
        tsgo,
        [
          '--ignoreConfig',
          '--noEmit',
          '--strict',
          '--target', 'ES2022',
          '--module', 'ESNext',
          '--moduleResolution', 'bundler',
          '--esModuleInterop',
          '--skipLibCheck',
          '--types', 'bun-types',
          'types/next-process-env-mirror.d.ts',
          ...TARGETS,
        ],
        { cwd: repoRoot, encoding: 'utf8', timeout: 240_000 },
      );

      if (res.error) {
        return simWorldFailure('tsgo invocation failed', res.error.message);
      }

      const output = `${res.stdout ?? ''}\n${res.stderr ?? ''}`;
      const lines = output.split(/\r?\n/).filter(Boolean);
      const failures: string[] = [];
      let completed = 0;

      for (const rel of TARGETS) {
        const fileErrors = lines.filter((line) => line.startsWith(`${rel}(`) || line.startsWith(`${rel}:`));
        ctx.recorder.event('main-types-tsc-check', { file: rel, errorCount: fileErrors.length, errors: fileErrors });
        if (fileErrors.length > 0) {
          failures.push(...fileErrors);
        } else {
          completed += 1;
        }
      }

      ctx.recorder.event('simkit.metric', { tasks: TARGETS.length, completed });
      if (failures.length > 0) {
        return simWorldFailure('MAIN-TYPES-EEFC704D9D98 typecheck failed', failures.join('\n'));
      }
      return { ok: true };
    },
  },
];
