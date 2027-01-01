import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('registry and landing admission work through both simulation engines', async () => {
  const root = mkdtempSync(join(tmpdir(), 'land-repair-50774-'));
  try {
    const result = await runSimWorlds({ worldId: 'supervisors', seed: 1, engine: 'both', only: 'LAND-REPAIR-50774-REST-REMAINING', stateRoot: root, runId: 'proof', expectBaseFile: null, isolate: 'inline' });
    expect(result.scenarios.map(row => [row.engine, row.expected, row.actual, row.verdict])).toEqual([
      ['legacy', 'green', 'pass', 'pass'], ['graph', 'green', 'pass', 'pass'],
    ]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
