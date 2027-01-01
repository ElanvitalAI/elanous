import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from './sim-world/kernel.js';

test('GOAL-LAND-REPAIR-58847-PROOF: U1-no-admin-callback skips admin email loop and preserves PROMISE-KEPT-ENT-TRIAL-NOTIFY-TRIGGER', async () => {
  const root = mkdtempSync(join(tmpdir(), 'land-repair-58847-'));
  try {
    const result = await runSimWorlds({
      worldId: 'supervisors',
      seed: 1,
      engine: 'both',
      only: 'GOAL-LAND-REPAIR-58847-PROOF',
      stateRoot: root,
      runId: 'land-repair-58847',
      expectBaseFile: null,
      isolate: 'inline',
    });
    expect(result.scenarios.map((row) => [row.engine, row.verdict, row.observedReason])).toEqual([
      ['legacy', 'pass', null],
      ['graph', 'pass', null],
    ]);
    expect(result.ok).toBe(true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 240000);
