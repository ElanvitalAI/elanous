import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from './sim-world/kernel.js';

test('repair 56078 proof exercises withdrawal and retained receipts in both engines', async () => {
  const root = mkdtempSync(join(tmpdir(), 'land-repair-56078-'));
  try {
    const result = await runSimWorlds({
      worldId: 'supervisors',
      seed: 1,
      engine: 'both',
      only: 'GOAL-LAND-REPAIR-56078-PROOF',
      stateRoot: root,
      runId: 'repair-56078',
      expectBaseFile: null,
      isolate: 'inline',
    });
    expect(result.scenarios.map(row => [row.engine, row.verdict, row.observedReason])).toEqual([
      ['legacy', 'pass', null],
      ['graph', 'pass', null],
    ]);
    expect(result.ok).toBe(true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 240_000);
