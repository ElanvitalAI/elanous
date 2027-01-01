// REPAIR-OWES-NO-SCENE — a goal that mends an open PR is not the goal that PR was made for, so its own proof scene is not asked of the PR.
import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { goalOfPr } from './main-repair-proof.js';

test('the goal of a PR is the one it was made for, never the one that mended it on its own branch', () => {
  const root = mkdtempSync(join(tmpdir(), 'goal-of-pr-'));
  try {
    const dir = join(root, 'loop-agents', 'fleet-conductor');
    mkdirSync(dir, { recursive: true });
    const row = (id: string, kind: string, pr: number) => ({ id, kind, pr, goal: `goal of ${id}`, status: 'done' });
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ batches: {}, goals: Object.fromEntries([
      row('LAND-REPAIR-7', 'land-repair', 7),              // mended a hand's PR
      row('LAND-REPAIR-8', 'land-repair', 8), row('PRODUCT-CELL', 'cell', 8), // mended a PR of the fleet
      row('LAND-REPAIR-9', 'land-repair', 90),             // brought a new PR of its own: it owes what its goal asks
    ].map(one => [one.id, one])) }));
    expect(goalOfPr(root, 7)).toBeUndefined();
    expect(goalOfPr(root, 8)?.id).toBe('PRODUCT-CELL');
    expect(goalOfPr(root, 90)?.id).toBe('LAND-REPAIR-9');
  } finally { rmSync(root, { recursive: true, force: true }); }
});
