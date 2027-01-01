import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { matchesContract, measure } from './GOAL-FU-MAIN-4B818E222241A3EFF33B-PROOF.js';

test('E1 removing the stray-config probe restores the pinned polluted-worktree failure', () => {
  const root = mkdtempSync(join(tmpdir(), 'shared-bare-disabled-'));
  try {
    const actual = measure(root, true);
    expect(matchesContract(actual)).toBe(false);
    expect(actual).toEqual([
      { ok: true, value: 'Worker <worker@example.com>' },
      { ok: true, value: 'Worker <worker@example.com>' },
      { ok: true, value: 'Worker <worker@example.com>' },
      { ok: true, value: 'Worker <worker@example.com>' },
    ]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
