import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { capsuleBaseSyncPolicy } from '../../../worker/fleet-child-harness-worktree.js';
import { runSimWorlds } from '../kernel.js';

test('registered supervisor scene verifies batch launch on pinned main', async () => {
  const root = mkdtempSync(join(tmpdir(), 'supervisor-pinned-main-'));
  try {
    const result = await runSimWorlds({
      worldId: 'supervisors', only: 'FU-MAIN-67FA90FB7F096CF40F5A-REST-OPEN',
      seed: 1, engine: 'legacy', runId: 'proof', stateRoot: root,
      expectBaseFile: null, isolate: 'inline',
    });
    expect(result.scenarios.map(row => [row.scenario, row.expected, row.verdict, row.diffFirstLine])).toEqual([
      ['FU-MAIN-67FA90FB7F096CF40F5A-REST-OPEN', 'green', 'pass', null],
    ]);
    expect(result.ok).toBe(true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, capsuleBaseSyncPolicy().timeoutMs);
