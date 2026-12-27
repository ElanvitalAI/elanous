import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('PR #56517 proof keeps LLM-KEY-ISSUER-CHECK-ALL-PROVIDERS green, clears dropped old head, and lands on green receipt', async () => {
  const root = mkdtempSync(join(tmpdir(), 'goal-land-repair-56517-'));
  try {
    const result = await runSimWorlds({
      worldId: 'supervisors',
      seed: 1,
      engine: 'both',
      only: 'GOAL-LAND-REPAIR-56517-PROOF',
      stateRoot: root,
      runId: 'goal-land-repair-56517-proof',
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
