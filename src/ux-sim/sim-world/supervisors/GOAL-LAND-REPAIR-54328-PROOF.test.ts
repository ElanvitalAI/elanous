import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('registered repair scene passes with its expected row', async () => {
  const root = mkdtempSync(join(tmpdir(), 'land-repair-54328-'));
  try {
    const result = await runSimWorlds({ worldId: 'supervisors', seed: 1, engine: 'legacy',
      only: 'GOAL-LAND-REPAIR-54328-PROOF', expectBaseFile: null, stateRoot: root, runId: 'proof', isolate: 'inline' });
    expect(result.scenarios.map(row => [row.scenario, row.actual, row.verdict, row.diffFirstLine])).toEqual([
      ['GOAL-LAND-REPAIR-54328-PROOF', 'pass', 'pass', null],
    ]);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120_000);
