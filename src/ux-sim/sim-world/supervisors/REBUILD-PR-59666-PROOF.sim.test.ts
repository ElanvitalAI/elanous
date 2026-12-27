import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('PR #59666 host check boundaries hold on both supervisor engines', async () => {
  const root = mkdtempSync(join(tmpdir(), 'rebuild-59666-'));
  try {
    const summary = await runSimWorlds({
      worldId: 'supervisors', only: 'REBUILD-PR-59666-PROOF', stateRoot: root,
      runId: 'proof', engine: 'both', seed: 1, expectBaseFile: null, isolate: 'inline',
    });
    for (const row of summary.scenarios) if (row.verdict !== 'pass') console.error(JSON.stringify(row));
    expect(summary.scenarios.map(row => [row.engine, row.verdict])).toEqual([
      ['legacy', 'pass'], ['graph', 'pass'],
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 180_000);
