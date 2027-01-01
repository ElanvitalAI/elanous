import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('LAND-REPAIR-60691 proof runs through both supervisor engines on the pinned scenario', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'land-repair-60691-proof-'));
  try {
    const result = await runSimWorlds({
      stateRoot,
      runId: 'land-repair-60691-proof',
      worldId: 'supervisors',
      only: 'GOAL-FU-MAIN-26E17D108274365D9D1E-PROOF',
      seed: 1,
      engine: 'both',
      isolate: 'inline',
      expectBaseFile: null,
    });
    expect(result.ok).toBe(true);
    expect(result.scenarios.map(({ engine, actual, verdict }) => [engine, actual, verdict])).toEqual([
      ['legacy', 'pass', 'pass'],
      ['graph', 'pass', 'pass'],
    ]);
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
}, 120_000);
