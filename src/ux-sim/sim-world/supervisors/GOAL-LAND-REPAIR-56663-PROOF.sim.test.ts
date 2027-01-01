import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('GOAL-LAND-REPAIR-56663-PROOF passes on both simulation engines', async () => {
  const root = mkdtempSync(join(tmpdir(), 'goal-land-repair-56663-proof-'));
  try {
    const result = await runSimWorlds({
      worldId: 'supervisors',
      only: 'GOAL-LAND-REPAIR-56663-PROOF',
      engine: 'both',
      stateRoot: root,
      runId: 'proof',
      seed: 1,
      expectBaseFile: null,
      isolate: 'inline',
    });
    expect(result.scenarios.map(row => [row.engine, row.verdict, row.diffFirstLine])).toEqual([
      ['legacy', 'pass', null],
      ['graph', 'pass', null],
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 60_000);
