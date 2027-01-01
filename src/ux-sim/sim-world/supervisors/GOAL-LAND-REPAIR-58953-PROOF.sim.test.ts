import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

const existingRepairProof = 'GOAL-LAND-REPAIR-58963-PROOF';

test('PR 58953 repair proof runs on both engines', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'land-repair-58953-proof-'));
  try {
    const result = await runSimWorlds({
      worldId: 'supervisors',
      seed: 1,
      engine: 'both',
      only: existingRepairProof,
      stateRoot,
      runId: 'land-repair-58953-proof',
      expectBaseFile: null,
      isolate: 'inline',
    });
    expect(result.scenarios.map(row => [row.engine, row.verdict, row.observedReason])).toEqual([
      ['legacy', 'pass', null],
      ['graph', 'pass', null],
    ]);
    expect(result.ok).toBe(true);
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
}, 240000);
