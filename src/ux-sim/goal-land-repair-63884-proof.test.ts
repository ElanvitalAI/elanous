import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from './sim-world/kernel.js';

test('isolated documentation sync proof passes twice through both engines', async () => {
  const root = mkdtempSync(join(tmpdir(), 'land-repair-63884-'));
  try {
    for (const runId of ['first', 'second']) {
      const result = await runSimWorlds({ worldId: 'supervisors', seed: 1, engine: 'both', only: 'GOAL-LAND-REPAIR-63884-PROOF', stateRoot: root, runId, expectBaseFile: null, isolate: 'inline' });
      expect(result.scenarios.map(row => [row.engine, row.verdict, row.observedReason, row.diffFirstLine])).toEqual([
        ['legacy', 'pass', null, null], ['graph', 'pass', null, null],
      ]);
      expect(result.ok).toBe(true);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 240_000);
