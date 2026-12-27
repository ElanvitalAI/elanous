import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from './sim-world/kernel.js';

test('both picked-cell scenes retain their distinct outcomes through the world runner', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'picked-cell-merge-'));
  try {
    for (const [id, expected, actual, verdict] of [
      ['PICKED-CELL-STARTS-ON-THE-FLEET', 'green', 'pass', 'pass'],
      ['PICKED-CELL-FLEET-LAUNCH-EVIDENCE', 'red', 'fail', 'xfail'],
    ] as const) {
      const result = await runSimWorlds({ stateRoot, runId: id, worldId: 'supervisors', only: id, seed: 1,
        engine: 'both', isolate: 'inline', expectBaseFile: null });
      expect(result.scenarios.map(row => [row.engine, row.expected, row.actual, row.verdict])).toEqual([
        ['legacy', expected, actual, verdict],
        ['graph', expected, actual, verdict],
      ]);
      expect(result.ok).toBe(true);
    }
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
}, 240000);
