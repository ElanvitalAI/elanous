import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from './sim-world/kernel.js';

test('phone watch and stop scene passes in both simulation engines', async () => {
  const root = mkdtempSync(join(tmpdir(), 'rebuild-65479-'));
  try {
    const result = await runSimWorlds({ worldId: 'supervisors', seed: 1, engine: 'both', only: 'REBUILD-PR-65479-PROOF', stateRoot: root, runId: 'rebuild-65479', expectBaseFile: null, isolate: 'inline' });
    expect(result.scenarios.map(row => [row.engine, row.verdict, row.observedReason])).toEqual([
      ['legacy', 'pass', null], ['graph', 'pass', null],
    ]);
    expect(result.ok).toBe(true);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120000);
