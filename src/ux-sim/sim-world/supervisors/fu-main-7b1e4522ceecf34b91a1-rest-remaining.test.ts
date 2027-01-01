import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('registered supervisor scene verifies proof-only landing evidence and pinned desktop scene', async () => {
  const root = mkdtempSync(join(tmpdir(), 'fu-main-7b1e4522-'));
  try {
    const result = await runSimWorlds({
      worldId: 'supervisors',
      only: 'FU-MAIN-7B1E4522CEECF34B91A1-REST-REMAINING',
      seed: 1,
      engine: 'legacy',
      runId: 'proof',
      stateRoot: root,
      expectBaseFile: null,
      isolate: 'inline',
    });
    expect(result.scenarios.map((row) => [row.engine, row.verdict, row.diffFirstLine])).toEqual([
      ['legacy', 'pass', null],
    ]);
    expect(result.ok).toBe(true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
