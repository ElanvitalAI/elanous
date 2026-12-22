import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

// VERB-EXECUTE-PRE-EFFECT-BARRIER-FU-RECEIPT — the barrier persists before dispatch and
// a crash before the receipt resumes with no handler replay and no lost undo.
test('the pre-effect barrier survives a crash before the receipt without replay', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'verb-execute-barrier-'));
  try {
    const run = await runSimWorlds({ worldId: 'supervisors', seed: 1, engine: 'graph',
      only: 'VERB-EXECUTE-PRE-EFFECT-BARRIER-FU-RECEIPT', stateRoot, runId: 'execute', expectBaseFile: null, isolate: 'inline' });
    expect(run.scenarios.map(row => [row.verdict, row.diffFirstLine])).toEqual([['pass', null]]);
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
}, 120_000);
