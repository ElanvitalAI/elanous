import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expectedRepairRailReplay, runRepairRailReplay } from '../ux-sim/sim-world/supervisors/p0-fix-merge-pulls-rail.js';
import { pullRailForLanding } from './rail-ledger-cli.js';

test('repair merge dispatches rail and waits for its commit to become installed', async () => {
  const universe = mkdtempSync(join(tmpdir(), 'repair-rail-'));
  try {
    expect(await runRepairRailReplay(universe, 1)).toEqual(expectedRepairRailReplay);
  } finally { rmSync(universe, { recursive: true, force: true }); }
});

test('P0 title or label pulls rail only with a valid main merge receipt', async () => {
  const calls: (readonly string[])[] = [];
  const deps = { emit: (args: readonly string[]) => { calls.push(args); return true; } };
  const merge = { baseRefName: 'main', mergedAt: '2026-12-07T05:00:00.000Z', mergeCommit: { oid: 'a'.repeat(40) } };
  expect(await pullRailForLanding(43850, { ...merge, title: 'P0 landing' }, '.', deps)).toBe(true);
  expect(await pullRailForLanding(43850, { ...merge, labels: [{ name: 'P0' }] }, '.', deps)).toBe(true);
  expect(await pullRailForLanding(43850, { ...merge, title: 'P0 landing', mergeCommit: null }, '.', deps)).toBe(false);
  expect(calls).toHaveLength(2);
});

test('a landing starts the on-demand rail when the regular trigger is not active', async () => {
  const calls: (readonly string[])[] = [];
  const sha = 'a'.repeat(40);
  const merge = { title: 'P0 landing', baseRefName: 'main', mergedAt: '2026-12-07T05:00:00.000Z', mergeCommit: { oid: sha } };
  expect(await pullRailForLanding(43850, merge, '.', {
    emit: () => false,
    launch: async args => { calls.push(args); },
  })).toBe(true);
  expect(calls).toHaveLength(1);
  expect(calls[0]?.slice(0, 2)).toEqual(['graph', 'run']);
  expect(calls[0]).toContain(`rail-landing:${sha}`);
});
