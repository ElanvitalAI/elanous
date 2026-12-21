import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('rewind preserves a pending effect and exact resume skips dispatch', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'verb-execute-'));
  try {
    const run = await runSimWorlds({ worldId: 'supervisors', seed: 1, engine: 'graph',
      only: 'VERB-EXECUTE-PRE-EFFECT-BARRIER-FU', stateRoot, runId: 'execute', expectBaseFile: null, isolate: 'inline' });
    expect(run.scenarios.map(row => [row.verdict, row.diffFirstLine])).toEqual([['pass', null]]);
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
}, 120_000);
