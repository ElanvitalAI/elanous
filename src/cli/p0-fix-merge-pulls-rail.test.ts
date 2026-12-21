import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expectedRepairRailReplay, runRepairRailReplay } from '../ux-sim/sim-world/supervisors/p0-fix-merge-pulls-rail.js';
import { isInsideOpsRoot } from '../instance/test-write-guard.js';
import { pullRailForLanding } from './rail-ledger-cli.js';

const dirs: string[] = [];
function isolatedRoot() {
  const dir = mkdtempSync(join(isInsideOpsRoot(tmpdir()) ? '/tmp' : tmpdir(), 'repair-rail-'));
  dirs.push(dir);
  return dir;
}
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

test('urgent repair dispatches rail and waits for its commit to become installed', async () => {
  expect(await runRepairRailReplay(isolatedRoot(), 1)).toEqual(expectedRepairRailReplay);
});

test('P0 title and label wait for batch', async () => {
  const calls: (readonly string[])[] = [];
  const deps = { stateRoot: isolatedRoot(), emit: (args: readonly string[]) => { calls.push(args); return true; } };
  const merge = { baseRefName: 'main', mergedAt: '2026-12-07T05:00:00.000Z', mergeCommit: { oid: 'a'.repeat(40) } };
  expect(await pullRailForLanding(43850, { ...merge, title: 'P0 landing' }, '.', deps)).toBe(false);
  expect(await pullRailForLanding(43850, { ...merge, labels: [{ name: 'P0' }] }, '.', deps)).toBe(false);
  expect(await pullRailForLanding(43850, { ...merge, title: 'P0 landing', mergeCommit: null }, '.', deps)).toBe(false);
  expect(calls).toHaveLength(0);
});

test('a landing starts the on-demand rail when the regular trigger is not active', async () => {
  const calls: (readonly string[])[] = [];
  const sha = 'a'.repeat(40);
  const merge = { title: '[CEO-urgent] landing', baseRefName: 'main', mergedAt: '2026-12-07T05:00:00.000Z', mergeCommit: { oid: sha } };
  expect(await pullRailForLanding(43850, merge, '.', {
    stateRoot: isolatedRoot(), emit: () => false,
    launch: async args => { calls.push(args); },
  })).toBe(true);
  expect(calls).toHaveLength(1);
  expect(calls[0]?.slice(0, 2)).toEqual(['graph', 'run']);
  expect(calls[0]).toContain(`rail-landing:${sha}`);
});
