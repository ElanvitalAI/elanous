import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('status board stall scene passes its registered expectation', async () => {
  const root = mkdtempSync(join(tmpdir(), 'sim-status-stall-'));
  try {
    const result = await runSimWorlds({ worldId: 'ops', seed: 33, engine: 'legacy', only: 'STATUS-BOARD-STALL-VISIBLE',
      stateRoot: root, runId: 'status-board-stall', expectBaseFile: null, isolate: 'inline' });
    expect(result.scenarios.map(row => [row.scenario, row.verdict])).toEqual([['STATUS-BOARD-STALL-VISIBLE', 'pass']]);
    expect(result.ok).toBe(true);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
