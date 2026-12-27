import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('held measurements and body-room boundaries pass on both engines', async () => {
  const root = mkdtempSync(join(tmpdir(), 'rebuild-54923-'));
  try {
    const result = await runSimWorlds({ worldId: 'supervisors', only: 'REBUILD-PR-54923-PROOF', engine: 'both', stateRoot: root, runId: 'proof', seed: 1, expectBaseFile: null, isolate: 'inline' });
    expect(result.scenarios.map(row => [row.engine, row.verdict, row.diffFirstLine])).toEqual([['legacy', 'pass', null], ['graph', 'pass', null]]);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120_000);
