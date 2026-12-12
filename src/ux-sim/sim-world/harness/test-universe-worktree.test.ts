import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runTestUniverseWorktree } from './test-universe-worktree.js';

test('TEST-UNIVERSE-WORKTREE-UNDER-PROD isolates test worktrees and preserves the production pool', () => {
  const root = mkdtempSync(join(tmpdir(), 'test-universe-worktree-'));
  try {
    const observations: unknown[] = [];
    const production: unknown[] = [];
    const result = runTestUniverseWorktree(root, {
      event(name, data) {
        if (name === 'test-worktree-observed') observations.push(data);
        if (name === 'production-worktree-observed') production.push(data);
      },
    });
    expect(result).toEqual({ ok: true });
    expect(observations).toEqual([
      { mode: 'default', insideState: true, outsideStateTouched: false },
      { mode: 'configured', insideState: true, outsideStateTouched: false },
    ]);
    expect(production).toEqual([{ insideConfiguredPool: true }]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
