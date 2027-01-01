import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('LAND-REPAIR-49343 runs the pinned Rail and landing admission scene in both engines', async () => {
  const root = mkdtempSync(join(tmpdir(), 'land-repair-49343-'));
  try {
    const result = await runSimWorlds({ worldId: 'supervisors', only: 'GOAL-LAND-REPAIR-49343-PROOF', engine: 'both',
      stateRoot: root, runId: 'land-repair-49343', seed: 1, expectBaseFile: null, isolate: 'inline' });
    expect(result.scenarios.map(row => [row.engine, row.verdict, row.diffFirstLine])).toEqual([
      ['legacy', 'pass', null], ['graph', 'pass', null],
    ]);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 60_000);
