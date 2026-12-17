import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('SPOT-IDLE-DESK-EXEC-HOST books a desk job under the spot that executes it (no idle retire mid-run)', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'spot-idle-desk-exec-host-'));
  try {
    const summary = await runSimWorlds({
      worldId: 'ops', only: 'SPOT-IDLE-DESK-EXEC-HOST', stateRoot, runId: 'spot-idle-desk-exec-host',
      engine: 'both', seed: 1, expectBaseFile: null, isolate: 'inline',
    });
    expect(summary.scenarios.map(row => [row.engine, row.verdict])).toEqual([['legacy', 'pass'], ['graph', 'pass']]);
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
}, 60_000);
