import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('PREPARE-REMOTE-KEEP-FAIL-LOG retains complete logs across cleanup and retries', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'prepare-remote-keep-fail-log-'));
  try {
    const summary = await runSimWorlds({
      worldId: 'ops', only: 'PREPARE-REMOTE-KEEP-FAIL-LOG', stateRoot, runId: 'prepare-remote-keep-fail-log',
      engine: 'both', seed: 1, expectBaseFile: null, isolate: 'inline',
    });
    expect(summary.scenarios.map(row => [row.engine, row.verdict])).toEqual([['legacy', 'pass'], ['graph', 'pass']]);
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
}, 60_000);
