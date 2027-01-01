import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from './sim-world/kernel.js';

test('higgsfield atelier engine repair proof runs in both engines', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'land-repair-54924-'));
  try {
    const result = await runSimWorlds({
      worldId: 'supervisors',
      only: 'GOAL-LAND-REPAIR-54924-PROOF',
      seed: 1,
      engine: 'both',
      stateRoot,
      runId: 'land-repair-54924',
      expectBaseFile: null,
      isolate: 'inline',
    });
    expect(result.scenarios.map(row => [row.engine, row.verdict, row.diffFirstLine])).toEqual([
      ['legacy', 'pass', null],
      ['graph', 'pass', null],
    ]);
    expect(result.ok).toBe(true);
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
}, 240000);
