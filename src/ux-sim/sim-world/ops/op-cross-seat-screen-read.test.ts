import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { runSimWorlds } from '../kernel.js';

test('OP-CROSS-SEAT-SCREEN-READ passes the registered SimKit expectation', async () => {
  const root = mkdtempSync(join(tmpdir(), 'sim-cross-seat-read-'));
  try {
    const result = await runSimWorlds({
      worldId: 'ops', only: 'OP-CROSS-SEAT-SCREEN-READ', seed: 1, engine: 'both',
      stateRoot: root, runId: 'cross-seat-read', expectBaseFile: null, isolate: 'inline',
    });
    expect(result.scenarios.map(row => [row.engine, row.expected, row.verdict, row.diffFirstLine])).toEqual([
      ['legacy', 'green', 'pass', null],
      ['graph', 'green', 'pass', null],
    ]);
    expect(result.ok).toBe(true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
