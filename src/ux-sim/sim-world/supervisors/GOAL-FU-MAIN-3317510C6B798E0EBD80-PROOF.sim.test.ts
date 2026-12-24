import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('named main recovery scenario runs through the proof on both engines', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'fu-main-proof-'));
  try {
    const summary = await runSimWorlds({ worldId: 'supervisors', only: 'GOAL-FU-MAIN-3317510C6B798E0EBD80-PROOF', stateRoot, runId: 'proof', engine: 'both', seed: 1, expectBaseFile: null, isolate: 'inline' });
    expect(summary.scenarios.map(row => [row.engine, row.actual, row.verdict])).toEqual([['legacy', 'pass', 'pass'], ['graph', 'pass', 'pass']]);
  } finally { rmSync(stateRoot, { recursive: true, force: true }); }
}, 60_000);
