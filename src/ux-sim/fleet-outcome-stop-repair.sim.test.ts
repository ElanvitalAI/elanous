import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from './sim-world/kernel.js';

test('outcome stops and operator holds coexist on the real placement path', async () => {
  const root = mkdtempSync(join(tmpdir(), 'outcome-stop-repair-'));
  try {
    const result = await runSimWorlds({ stateRoot: root, runId: 'outcome-stop-repair', worldId: 'fleet', only: 'FLEET-OUTCOME-STOP', seed: 1, engine: 'both', isolate: 'inline', expectBaseFile: null });
    expect(result.scenarios.map(row => [row.engine, row.actual, row.verdict])).toEqual([
      ['legacy', 'pass', 'pass'], ['graph', 'pass', 'pass'],
    ]);
    expect(result.ok).toBe(true);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120_000);
