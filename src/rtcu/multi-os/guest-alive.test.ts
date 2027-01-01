import { expect, test } from 'bun:test';
import { checkWindowsBoot, windowsBootTime } from './guest-alive';
import type { PrlRun } from '../../land-graph/win-scenario-prlctl-transport';

const initial = '2026-12-29T09:00:00.0000000Z';
test('accepts only a complete Windows boot timestamp', () => {
  for (const stdout of ['', 'unknown', '0', '2026-12-29', `${initial}\nextra`]) {
    expect(windowsBootTime(() => ({ status: 0, stdout }), 'vm')).toBeNull();
  }
  for (const run of [() => ({ status: 1, stdout: initial }), () => ({ status: 0, stdout: initial, timedOut: true }), () => { throw Error('offline'); }] satisfies PrlRun[]) {
    expect(windowsBootTime(run, 'vm')).toBeNull();
  }
  expect(windowsBootTime(() => ({ status: 0, stdout: `${initial}\n` }), 'vm')).toBe(initial);
});
test('changed and unknown observations fail closed', () => {
  expect(checkWindowsBoot(() => ({ status: 0, stdout: initial }), 'vm', initial)).toBeNull();
  expect(checkWindowsBoot(() => ({ status: 0, stdout: '2026-12-29T10:00:00.0000000Z' }), 'vm', initial)).toBe('Windows restarted at 2026-12-29T10:00:00.0000000Z. Ask a person before continuing; unverified work may be lost.');
  expect(checkWindowsBoot(() => ({ status: null, stdout: '' }), 'vm', initial)).toBe('Could not verify when Windows started. Ask a person before continuing.');
});

test('pending restart observations do not confuse unknown with clear', async () => {
  const { windowsRestartPending } = await import('./guest-alive');
  expect(windowsRestartPending(() => ({ status: 0, stdout: 'pending\n' }), 'vm')).toBe(true);
  expect(windowsRestartPending(() => ({ status: 0, stdout: 'clear\n' }), 'vm')).toBe(false);
  for (const stdout of ['', 'unknown', '0', 'clear\npending']) expect(windowsRestartPending(() => ({ status: 0, stdout }), 'vm')).toBeNull();
  expect(windowsRestartPending(() => ({ status: 1, stdout: 'clear' }), 'vm')).toBeNull();
  expect(windowsRestartPending(() => ({ status: 0, stdout: 'clear', timedOut: true }), 'vm')).toBeNull();
});
