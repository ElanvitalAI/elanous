import { expect, test } from 'bun:test';
import { reclaimBlind } from '../kit/reap/worktree-reclaim.js';
import { withSystemDirs } from './tick-process.js';

test('a cron PATH gains the system dirs once and keeps its order', () => {
  expect(withSystemDirs('/a/bin:/usr/bin:/bin')).toBe('/a/bin:/usr/bin:/bin:/usr/sbin:/sbin');
  expect(withSystemDirs('/usr/sbin:/usr/bin')).toBe('/usr/sbin:/usr/bin:/sbin');
  expect(withSystemDirs(undefined)).toBe('/usr/sbin:/sbin');
});
test('a run that could not read one process cwd is blind; a run that kept every tree for a reason is not', () => {
  expect(reclaimBlind({ removed: [], kept: { 'process cwd unknown': 276, 'seat root': 4 } })).toBe(true);
  expect(reclaimBlind({ removed: [], kept: { 'younger than 6h': 9 } })).toBe(false);
  expect(reclaimBlind({ removed: ['/x'], kept: { 'process cwd unknown': 1 } })).toBe(false);
});
