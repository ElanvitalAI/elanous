import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';
import { CELL } from './autopsy-pr-refused-then-closed-stale-head.js';

test('seven stale-head refusals recover through the registered land scene', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'sim-stale-head-'));
  try {
    const summary = await runSimWorlds({
      stateRoot, runId: 'stale-head-recovery', worldId: 'land', seed: 1, engine: 'graph', only: CELL, expectBaseFile: null, isolate: 'inline',
    });
    expect(summary.scenarios.map(({ scenario, verdict }) => ({ scenario, verdict }))).toEqual([
      { scenario: CELL, verdict: 'pass' },
    ]);
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
});
