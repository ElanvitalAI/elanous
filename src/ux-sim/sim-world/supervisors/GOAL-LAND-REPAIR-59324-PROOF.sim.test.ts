import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('PR 59324 proof runs on both simulation engines', async () => {
  const root = mkdtempSync(join(tmpdir(), 'land-repair-59324-'));
  try {
    const result = await runSimWorlds({ worldId: 'supervisors', seed: 1, engine: 'both', only: 'GOAL-LAND-REPAIR-59324-PROOF',
      stateRoot: root, runId: 'land-repair-59324', expectBaseFile: null, isolate: 'inline' });
    expect(result.scenarios.map(row => [row.engine, row.expected, row.verdict, row.observedReason])).toEqual([
      ['legacy', 'green', 'pass', null], ['graph', 'green', 'pass', null],
    ]);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120000);
