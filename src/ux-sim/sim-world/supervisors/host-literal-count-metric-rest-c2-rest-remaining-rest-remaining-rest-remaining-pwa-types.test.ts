import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';

test('host selection scene is compatible with Next ProcessEnv', () => {
  const file = 'src/ux-sim/sim-world/supervisors/host-literal-count-metric-rest-c2-rest-remaining-rest-remaining-rest-remaining.ts';
  // Source: COREFIX-48506-pwa-types.test.ts bounds the targeted compiler at 90 seconds.
  const compilerTimeoutMs = 90_000;
  const result = spawnSync(resolve('node_modules/.bin/tsgo'), [
    '--ignoreConfig', '--noEmit', '--skipLibCheck', '--strict', '--module', 'esnext',
    '--moduleResolution', 'bundler', '--target', 'es2022', '--types', 'bun-types',
    'apps/pwa/node_modules/next/types/global.d.ts', file,
  ], { cwd: resolve('.'), encoding: 'utf8', timeout: compilerTimeoutMs });
  expect(result.error).toBeUndefined();
  if (result.status === null) throw new Error('Type checker did not exit normally');
  expect([0, 1]).toContain(result.status);
  const diagnostics = `${result.stdout}\n${result.stderr}`;
  if (result.status !== 0) expect(diagnostics).toMatch(/error TS\d+:/);
  expect(diagnostics).not.toContain(`${file}(`);
}, 120_000);
