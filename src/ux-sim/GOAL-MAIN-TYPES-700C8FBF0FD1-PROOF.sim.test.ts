import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from './sim-world/kernel.js';

test('desktop type repair proof runs in both engines', async () => {
  const root = mkdtempSync(join(tmpdir(), 'main-types-proof-'));
  try {
    const result = await runSimWorlds({ stateRoot: root, runId: 'main-types-proof', worldId: 'supervisors', only: 'GOAL-MAIN-TYPES-700C8FBF0FD1-PROOF', seed: 1, engine: 'both', isolate: 'inline', expectBaseFile: null });
    expect(result.scenarios.map(row => [row.engine, row.actual, row.verdict])).toEqual([
      ['legacy', 'pass', 'pass'], ['graph', 'pass', 'pass'],
    ]);
    expect(result.ok).toBe(true);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 180_000);
