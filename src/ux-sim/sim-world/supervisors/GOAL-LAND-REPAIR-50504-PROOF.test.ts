import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('PR #50504 proof preserves permission sim, refuses red/conflict, and lands on same-head green receipt', async () => {
  const root = mkdtempSync(join(tmpdir(), 'goal-land-repair-50504-'));
  try {
    const result = await runSimWorlds({
      worldId: 'supervisors',
      seed: 1,
      engine: 'both',
      only: 'GOAL-LAND-REPAIR-50504-PROOF',
      stateRoot: root,
      runId: 'goal-land-repair-50504-proof',
      expectBaseFile: null,
      isolate: 'inline',
    });
    expect(result.ok, JSON.stringify(result.scenarios)).toBe(true);
    expect(result.scenarios.map(row => [row.engine, row.expected, row.actual, row.verdict])).toEqual([
      ['legacy', 'green', 'pass', 'pass'],
      ['graph', 'green', 'pass', 'pass'],
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 240_000);
