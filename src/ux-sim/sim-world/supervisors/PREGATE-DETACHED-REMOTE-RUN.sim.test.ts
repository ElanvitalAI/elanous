import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('supervisors/PREGATE-DETACHED-REMOTE-RUN waits for a complete receipt on both engines', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'detached-pregate-'));
  try {
    const summary = await runSimWorlds({
      worldId: 'supervisors', only: 'GOAL-LAND-REPAIR-49160-PROOF', seed: 1, engine: 'both',
      expectBaseFile: null, stateRoot, runId: 'detached-pregate', isolate: 'inline',
    });
    expect(summary.scenarios.map(row => [row.engine, row.verdict])).toEqual([
      ['legacy', 'pass'], ['graph', 'pass'],
    ]);
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
});

test('supervisors/GOAL-LAND-REPAIR-49160-PROOF keeps its green expect shard wired', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'detached-pregate-expect-'));
  try {
    const summary = await runSimWorlds({
      worldId: 'supervisors', only: 'GOAL-LAND-REPAIR-49160-PROOF', seed: 1, engine: 'both',
      expectBaseFile: join(import.meta.dir, '../../worlds/expect/supervisors/pregate-detached-remote-run.json'),
      stateRoot, runId: 'detached-pregate-expect', isolate: 'inline',
    });
    expect(summary.scenarios.map(row => row.verdict)).toEqual(['pass', 'pass']);
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
});
