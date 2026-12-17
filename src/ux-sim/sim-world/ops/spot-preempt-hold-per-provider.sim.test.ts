import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('SPOT-PREEMPT-HOLD-PER-PROVIDER holds only the reclaimed provider/region', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'spot-preempt-hold-per-provider-'));
  try {
    const summary = await runSimWorlds({
      worldId: 'ops', only: 'SPOT-PREEMPT-HOLD-PER-PROVIDER', stateRoot, runId: 'spot-preempt-hold-per-provider',
      engine: 'both', seed: 1, expectBaseFile: null, isolate: 'inline',
    });
    expect(summary.scenarios.map(row => [row.engine, row.verdict])).toEqual([['legacy', 'pass'], ['graph', 'pass']]);
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
}, 60_000);
