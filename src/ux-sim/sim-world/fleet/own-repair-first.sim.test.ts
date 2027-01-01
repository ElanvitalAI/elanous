import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { appFixesDir } from '../../../domains/app-fix-ledger.js';
import { ownFirst, ownRepairs, ownRuns } from '../../../kit/fleet-conductor/own-repair.js';
import { runSimKit } from '../../simkit/run.js';

test('a repair the owner orders in the own chat goes first, two at most', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'own-repair-'));
  try {
    const result = await runSimKit({ ref: 'fleet/OWN-REPAIR-FIRST', seeds: [1], isolate: 'inline', isolationDeps: { lockParent: parent, portFree: async () => true }, parent, publish: () => null, sourceHead: null });
    expect(result.receipt.why).toEqual([]);
    expect(result.receipt.verdict).toBe('green');
  } finally { rmSync(parent, { recursive: true, force: true }); }
}, 120_000);

test('a broken main stays in front, and a file nobody can read marks nothing', () => {
  const goal = (id: string, more: object = {}) => ({ id, status: 'verified', at: id, askRunId: `run-${id}`, main: false, ...more });
  const main = goal('m', { main: true }), a = goal('a'), b = goal('b'), c = goal('c'), all = [main, a, b, c], ahead = (g: typeof a): boolean => g.main;
  const { front, places } = ownRepairs(new Set(['run-c']), all, all, ahead, 2);
  expect(front.map(g => g.id)).toEqual(['c']);
  expect([...places]).toEqual([['c', 2]]);
  expect(ownFirst(all, front, ahead).map(g => g.id)).toEqual(['m', 'c', 'a', 'b']);
  expect(ownRepairs(new Set(['run-c']), all, all, ahead, 0).front).toEqual([]);
  const root = mkdtempSync(join(tmpdir(), 'own-runs-'));
  expect(ownRuns(root).size).toBe(0);
  mkdirSync(appFixesDir(root), { recursive: true }); writeFileSync(join(appFixesDir(root), 'fixes.json'), '{broken');
  expect(ownRuns(root).size).toBe(0);
  writeFileSync(join(appFixesDir(root), 'fixes.json'), JSON.stringify([{ runId: 'run-1' }, { runId: 'run-2', told: 'installed' }, { runId: '' }]));
  expect([...ownRuns(root)]).toEqual(['run-1']);
  rmSync(root, { recursive: true, force: true });
});
