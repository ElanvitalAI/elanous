import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('guardian deputy logs execution only after the prescribed duty runs', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'guardian-deputy-'));
  try {
    const result = await runSimWorlds({
      worldId: 'guardian', only: 'GUARDIAN-DEPUTY-EXEC-FAIL', stateRoot,
      runId: 'guardian-deputy', engine: 'both', seed: 1, expectBaseFile: null, isolate: 'inline',
    });
    expect(result.scenarios.map(row => [row.engine, row.verdict, row.observedReason])).toEqual([
      ['legacy', 'pass', null],
      ['graph', 'pass', null],
    ]);
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
});
