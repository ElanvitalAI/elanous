import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from './sim-world/kernel.js';

const id = 'GOAL-LAND-REPAIR-63567-PROOF';
test('adaptive VM memory proof runs on both simulation engines', async () => {
  const root = mkdtempSync(join(tmpdir(), 'land-repair-63567-'));
  try {
    const result = await runSimWorlds({ stateRoot: root, runId: 'land-repair-63567', worldId: 'supervisors', only: id, seed: 1, engine: 'both', isolate: 'inline', expectBaseFile: null });
    expect(result.ok).toBe(true);
    expect(result.scenarios.map(row => [row.engine, row.actual, row.verdict])).toEqual([
      ['legacy', 'pass', 'pass'], ['graph', 'pass', 'pass'],
    ]);
  } finally { rmSync(root, { recursive: true, force: true }); }
// source: 내부 문서 `SIMKIT`
}, 120_000);
