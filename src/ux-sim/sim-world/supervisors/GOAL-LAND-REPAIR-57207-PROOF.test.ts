import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('PR #57207 proof promotes land_refusal_top1_cleared_1h to primary, preserves LAND-KPI-TARGET-FROM-TARGETS, clears proof-only, and lands on green receipt', async () => {
  const root = mkdtempSync(join(tmpdir(), 'goal-land-repair-57207-'));
  try {
    const result = await runSimWorlds({
      worldId: 'supervisors',
      seed: 1,
      engine: 'both',
      only: 'GOAL-LAND-REPAIR-57207-PROOF',
      stateRoot: root,
      runId: 'goal-land-repair-57207-proof',
      expectBaseFile: null,
      isolate: 'inline',
    });
    expect(result.ok, JSON.stringify(result.scenarios)).toBe(true);
    expect(result.scenarios.map((row) => [row.engine, row.expected, row.actual, row.verdict])).toEqual([
      ['legacy', 'green', 'pass', 'pass'],
      ['graph', 'green', 'pass', 'pass'],
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 240_000);
