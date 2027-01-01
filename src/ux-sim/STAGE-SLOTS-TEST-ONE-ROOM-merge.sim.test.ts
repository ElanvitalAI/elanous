import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from './sim-world/kernel.js';

test('main stage slots scene survives the merge', async () => {
  const root = mkdtempSync(join(tmpdir(), 'stage-slots-merge-'));
  try {
    const result = await runSimWorlds({ stateRoot: root, runId: 'stage-slots-merge', worldId: 'supervisors', only: 'STAGE-SLOTS-TEST-ONE-ROOM', seed: 1, engine: 'both', isolate: 'inline', expectBaseFile: null });
    expect(result.scenarios.map(row => [row.engine, row.actual, row.verdict])).toEqual([
      ['legacy', 'pass', 'pass'], ['graph', 'pass', 'pass'],
    ]);
    expect(result.ok).toBe(true);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120_000);
