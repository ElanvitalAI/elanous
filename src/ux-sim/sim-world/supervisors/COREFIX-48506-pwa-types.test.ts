import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

// The PWA's Next declaration narrows NODE_ENV, unlike the root-only typecheck.
test('COREFIX-48506 is compatible with Next ProcessEnv', () => {
  const file = 'src/ux-sim/sim-world/supervisors/COREFIX-48506.ts';
  expect(existsSync(resolve('apps/pwa/node_modules/next/types/global.d.ts'))).toBe(true);
  // 출처: goal-main-types-a4446b8df1a0-proof.ts bounds the targeted compiler at 90 seconds.
  const compilerTimeoutMs = 90_000;
  const result = spawnSync(resolve('node_modules/.bin/tsgo'), [
    '--ignoreConfig', '--noEmit', '--skipLibCheck', '--strict', '--module', 'esnext',
    '--moduleResolution', 'bundler', '--target', 'es2022', '--types', 'bun-types',
    'apps/pwa/node_modules/next/types/global.d.ts', file,
  ], { cwd: resolve('.'), encoding: 'utf8', timeout: compilerTimeoutMs });
  expect(result.error).toBeUndefined();
  if (result.status === null) throw new Error('targeted compiler did not exit');
  expect([0, 1]).toContain(result.status);
  const diagnostics = `${result.stdout}\n${result.stderr}`;
  if (result.status !== 0) expect(diagnostics).toMatch(/error TS\d+:/);
  expect(diagnostics).not.toContain(`${file}(`);
}, 120000);
