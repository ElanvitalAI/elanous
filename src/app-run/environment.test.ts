import { expect, test } from 'bun:test';
import { appEnvironment } from './environment.js';
import { composeHooks } from './compose.js';
import { readFileSync } from 'node:fs';
import { scanTsWaitLinesWithoutReason } from '../../scripts/ratchets/wait-lines-reason.js';
import { startAppService } from '../nexus/apps/app-service-runtime.js';

test('only app names are passed and process-control names are excluded', () => {
  expect({ ...appEnvironment({ APP_COLOR: 'blue', APP_EMPTY: '', PATH: 'x', HOME: 'x', NODE_OPTIONS: 'x', BASH_ENV: 'x', ELANOUS_APP_DATA_DIR: 'x', APP_BAD: '\0' }) }).toEqual({ APP_COLOR: 'blue', APP_EMPTY: '' });
  expect({ ...appEnvironment(undefined) }).toEqual({});
  expect(composeHooks('example').env?.()).toBeUndefined();
});

test('the old exit-hook name triggers the wait guard but the current name does not', () => {
  const source = readFileSync(new URL('./compose.ts', import.meta.url), 'utf8');
  const oldSource = source.replaceAll('onSleep', 'sleep');
  expect(scanTsWaitLinesWithoutReason(oldSource, 'src/app-run/compose.ts')).toEqual([
    { file: 'src/app-run/compose.ts', line: 16, text: 'finally { sleep?.(code, signal); }' },
  ]);
  expect(scanTsWaitLinesWithoutReason(source, 'src/app-run/compose.ts')).toEqual([]);
});

test.skipIf(process.platform === 'darwin')('unsupported platforms refuse before evaluating app hooks', async () => {
  let called = false;
  await expect(startAppService({
    sealed: {} as never,
    runtimeRoot: '/unused', ownerId: 'owner', runId: 'run',
    stillAuthorized: () => { called = true; return true; },
    hooks: { env: () => { called = true; return {}; } },
  })).rejects.toThrow('app service refused');
  expect(called).toBe(false);
});

test('composed exit hook is not mistaken for an unexplained wait', () => {
  const hooks = composeHooks('example');
  expect(() => { hooks.onExit?.(3, null); hooks.onExit?.(3, null); }).not.toThrow();
  const source = readFileSync(new URL('./compose.ts', import.meta.url), 'utf8');
  expect(scanTsWaitLinesWithoutReason(source, 'src/app-run/compose.ts')).toEqual([]);
});
