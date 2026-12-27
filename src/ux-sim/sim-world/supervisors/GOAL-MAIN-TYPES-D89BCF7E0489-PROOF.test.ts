import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('registered proof runs the affected scenes and checks their types', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'main-types-proof-'));
  try {
    const result = await runSimWorlds({
      worldId: 'supervisors', only: 'GOAL-MAIN-TYPES-D89BCF7E0489-PROOF',
      stateRoot, runId: 'main-types-proof', engine: 'graph', seed: 1,
      expectBaseFile: null, isolate: 'inline',
    });
    expect(result.scenarios.map(row => [row.engine, row.verdict, row.diffFirstLine])).toEqual([
      ['graph', 'pass', null],
    ]);
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
}, 400_000);
