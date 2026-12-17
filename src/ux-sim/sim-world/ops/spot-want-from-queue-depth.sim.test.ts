import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('SPOT-WANT-FROM-QUEUE-DEPTH counts the desk queue-depth need, not the step-capped ask', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'spot-want-from-queue-depth-'));
  try {
    const summary = await runSimWorlds({
      worldId: 'ops', only: 'SPOT-WANT-FROM-QUEUE-DEPTH', stateRoot, runId: 'spot-want-from-queue-depth',
      engine: 'both', seed: 1, expectBaseFile: null, isolate: 'inline',
    });
    expect(summary.scenarios.map(row => [row.engine, row.verdict])).toEqual([['legacy', 'pass'], ['graph', 'pass']]);
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
}, 60_000);
