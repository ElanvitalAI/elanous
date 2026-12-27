import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('PREGATE-RUNTIME-FROM-REPO-FINISH', async () => {
  const root = mkdtempSync(join(tmpdir(), 'pregate-finish-'));
  try {
    const result = await runSimWorlds({ worldId: 'supervisors', only: 'PREGATE-RUNTIME-FROM-REPO-FINISH', engine: 'both',
      stateRoot: root, runId: 'pregate-finish', seed: 1, expectBaseFile: null, isolate: 'inline' });
    expect(result.scenarios.map(row => [row.engine, row.verdict, row.diffFirstLine])).toEqual([
      ['legacy', 'pass', null], ['graph', 'pass', null],
    ]);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 60_000);
