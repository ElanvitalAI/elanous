import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('ops/PREGATE-DETACHED-REMOTE-RUN publishes one train-readable receipt after SSH loss', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'detached-pregate-'));
  try {
    const summary = await runSimWorlds({
      worldId: 'ops', only: 'PREGATE-DETACHED-REMOTE-RUN', seed: 1, engine: 'legacy',
      expectBaseFile: null, stateRoot, runId: 'detached-pregate', isolate: 'inline',
    });
    expect(summary.scenarios.map(row => row.verdict)).toEqual(['pass']);
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
});
