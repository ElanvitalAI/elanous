import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('SPOT-USERNS-JOB-MIRROR-ACCESS-FAIL: desk-picked spot first · no-host-reached is infra', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'spot-userns-job-mirror-access-fail-'));
  try {
    const summary = await runSimWorlds({
      worldId: 'ops', only: 'SPOT-USERNS-JOB-MIRROR-ACCESS-FAIL', stateRoot, runId: 'spot-userns-job-mirror-access-fail',
      engine: 'both', seed: 1, expectBaseFile: null, isolate: 'inline',
    });
    expect(summary.scenarios.map(row => [row.engine, row.verdict])).toEqual([['legacy', 'pass'], ['graph', 'pass']]);
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
}, 60_000);
