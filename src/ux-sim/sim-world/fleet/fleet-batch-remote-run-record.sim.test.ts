import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('fleet/CHILD-HARNESS-BATCH-REMOTE-SPAWN-8 passes through the fleet world shard', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'fleet-batch-remote-run-record-'));
  try {
    const result = await runSimWorlds({
      worldId: 'fleet',
      seed: 1,
      engine: 'both',
      only: 'CHILD-HARNESS-BATCH-REMOTE-SPAWN-8',
      stateRoot,
      runId: 'fleet-batch-remote-run-record-s1',
      expectBaseFile: null,
      isolate: 'inline',
    });
    expect(result.scenarios.map((row) => [row.engine, row.scenario, row.verdict, row.observedReason]))
      .toEqual([
        ['legacy', 'CHILD-HARNESS-BATCH-REMOTE-SPAWN-8', 'pass', null],
        ['graph', 'CHILD-HARNESS-BATCH-REMOTE-SPAWN-8', 'pass', null],
      ]);
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
}, 60_000);
