import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { tmpdir } from 'node:os';
import { runSimWorldPackInProcess } from '../kernel.js';
import { ownerBoard } from './GOAL-LAND-REPAIR-STALE-OWNERS-PROOF.js';

let root: string | undefined;
afterEach(() => {
  if (!root) return;
  resetElanousConfigDir();
  rmSync(root, { recursive: true, force: true });
  root = undefined;
});

function scene(owners: string[]) {
  root = mkdtempSync(join(tmpdir(), 'stale-owners-'));
  setElanousConfigDir(root);
  return ownerBoard(root, owners);
}

test('unknown PRs defer release and a live lease or coordinator keeps ownership', async () => {
  const { start, tick, grace, stepMs, board, releases, lease } = scene(['HAND-01', 'OP', 'DIRECTOR', 'TC']);
  await tick(start);
  const now = start + grace + stepMs;
  await tick(now, 'prs');
  expect(releases()).toHaveLength(0);
  expect(lease(now).ok).toBe(true);
  await tick(now + stepMs);
  expect(board().items.map(c => c.owner)).toEqual(['HAND-01', 'OP', 'DIRECTOR', 'TC']);
}, 30_000);

test('an unreadable hand census interrupts continuous absence', async () => {
  const { start, tick, grace, stepMs, board } = scene(['HAND-01']);
  await tick(start);
  await tick(start + grace, 'hands');
  await tick(start + grace + stepMs);
  expect(board().items[0]?.owner).toBe('HAND-01');
  await tick(start + grace + stepMs + grace + stepMs);
  expect(board().items[0]?.owner).toBeUndefined();
});

test('registered stale-owner scene passes on both engines', async () => {
  const only = 'GOAL-LAND-REPAIR-STALE-OWNERS-PROOF';
  const packRoot = join(import.meta.dir, '../../worlds');
  const runDir = mkdtempSync(join(tmpdir(), 'owner-pack-'));
  try {
    const result = await runSimWorldPackInProcess({
      world: 'supervisors', only, packRoot, runDir, seed: 1, engine: 'both',
      expectFile: join(packRoot, 'expect', 'supervisors', only + '.json'), expectBaseFile: null,
    });
    expect(result.rows.map(row => [row.engine, row.actual, row.verdict])).toEqual([
      ['legacy', 'pass', 'pass'], ['graph', 'pass', 'pass'],
    ]);
  } finally {
    rmSync(runDir, { recursive: true, force: true });
  }
}, 30_000);
