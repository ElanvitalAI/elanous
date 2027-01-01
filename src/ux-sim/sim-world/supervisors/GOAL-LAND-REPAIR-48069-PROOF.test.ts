import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { runSimWorlds } from '../kernel.js';

test('land repair 48069 proof runs the repaired and main consumer paths', async () => {
  const stateRoot = mkdtempSync(`${tmpdir()}/land-repair-48069-`);
  try {
    const result = await runSimWorlds({
      worldId: 'supervisors',
      runId: 'land-repair-48069',
      only: 'GOAL-LAND-REPAIR-48069-PROOF',
      seed: 1,
      engine: 'both',
      stateRoot,
      isolate: 'inline',
      expectBaseFile: null,
    });
    expect(result.scenarios.map(row => [row.engine, row.actual, row.verdict])).toEqual([
      ['legacy', 'pass', 'pass'], ['graph', 'pass', 'pass'],
    ]);
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
}, 180_000);
