import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('PR 59220 recovery proof runs on both simulation engines', async () => {
  const root = mkdtempSync(join(tmpdir(), 'rebuild-59220-proof-'));
  try {
    const result = await runSimWorlds({ worldId: 'supervisors', only: 'REBUILD-PR-59220-PROOF', engine: 'both', stateRoot: root, runId: 'proof', seed: 1, expectBaseFile: null, isolate: 'inline' });
    expect(result.scenarios.map(row => [row.engine, row.verdict, row.diffFirstLine])).toEqual([
      ['legacy', 'pass', null], ['graph', 'pass', null],
    ]);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 180_000);
