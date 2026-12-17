import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('NEXUS-TEST-CANDIDATES-HEALTH-FILTER drops down test hosts', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'nexus-test-candidates-health-filter-'));
  try {
    const summary = await runSimWorlds({
      worldId: 'ops', only: 'NEXUS-TEST-CANDIDATES-HEALTH-FILTER', stateRoot, runId: 'nexus-test-candidates-health-filter',
      engine: 'both', seed: 1, expectBaseFile: null, isolate: 'inline',
    });
    expect(summary.scenarios.map(row => [row.engine, row.verdict])).toEqual([['legacy', 'pass'], ['graph', 'pass']]);
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
}, 60_000);
