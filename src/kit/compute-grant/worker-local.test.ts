// SPOT-OUTBOUND-ONLY-WORKER repair (12-26) — the outbound-only pull worker resolves its brain-token
// path (spot-fleet.ts runFleetAssignment) before its first receipt, and workerRunDir('darwin') threw
// «Unsupported worker platform», killing the real worker on every macOS host (same-HEAD RED at 7d8bc3a8:
// GOAL-SPOT-PULL-QUEUE-ALL-WORK-PROOF 0 pass / 1 fail). The run_dirs table gains darwin, resolved under
// HOME — the elanousStateRoot (~/.elanous) convention — mirroring win32's LOCALAPPDATA join, and a
// missing or relative HOME is refused by name.
import { expect, test } from 'bun:test';
import { workerPolicy, workerRunDir } from './worker-local.js';

const env = (home?: string) => ({ ...(home ? { HOME: home } : {}) }) as unknown as NodeJS.ProcessEnv;

test('the packaged run_dirs table names linux, win32 and darwin', () => {
  expect(workerPolicy().run_dirs).toMatchObject({ linux: '/run/elanous', win32: 'Elanous\\run', darwin: '.elanous/run' });
});

test('linux keeps its absolute /run/elanous as the whole path', () => {
  expect(workerRunDir('linux', env('/unrelated'))).toBe('/run/elanous');
});

test('darwin resolves the run dir under HOME so the outbound-only worker boots on macOS', () => {
  expect(workerRunDir('darwin', env('/Users/spot'))).toBe('/Users/spot/.elanous/run');
});

test('darwin refuses a missing, empty or relative HOME by name', () => {
  expect(() => workerRunDir('darwin', env())).toThrow('Missing HOME');
  expect(() => workerRunDir('darwin', env(''))).toThrow('Missing HOME');
  expect(() => workerRunDir('darwin', env('relative/home'))).toThrow('Missing HOME');
});

test('win32 keeps joining under an absolute LOCALAPPDATA', () => {
  expect(workerRunDir('win32', { LOCALAPPDATA: 'C:\\Users\\w\\AppData\\Local' } as unknown as NodeJS.ProcessEnv))
    .toBe('C:\\Users\\w\\AppData\\Local\\Elanous\\run');
  expect(() => workerRunDir('win32', env())).toThrow('Missing LOCALAPPDATA');
});

test('a platform outside the run_dirs table stays unsupported', () => {
  expect(() => workerRunDir('freebsd' as NodeJS.Platform, env('/x'))).toThrow('Unsupported worker platform');
});
