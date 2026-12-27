import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('LAND-REPAIR-58380 proof runs both engines with its registered green expectation', async () => {
  const root = mkdtempSync(join(tmpdir(), 'land-repair-58380-'));
  try {
    const result = await runSimWorlds({ worldId: 'supervisors', seed: 1, engine: 'both', only: 'GOAL-LAND-REPAIR-58380-PROOF',
      stateRoot: root, runId: 'land-repair-58380', expectBaseFile: null, isolate: 'inline' });
    expect(result.scenarios.map(row => [row.engine, row.expected, row.verdict, row.observedReason])).toEqual([
      ['legacy', 'green', 'pass', null], ['graph', 'green', 'pass', null],
    ]);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 30000);
