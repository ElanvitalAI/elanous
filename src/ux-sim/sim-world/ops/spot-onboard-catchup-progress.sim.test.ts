import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('SPOT-ONBOARD-CATCHUP-PROGRESS: onboarding steps write start and end rows', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'spot-onboard-catchup-progress-'));
  try {
    const summary = await runSimWorlds({
      worldId: 'ops', only: 'SPOT-ONBOARD-CATCHUP-PROGRESS', stateRoot, runId: 'spot-onboard-catchup-progress',
      engine: 'both', seed: 1, expectBaseFile: null, isolate: 'inline',
    });
    expect(summary.scenarios.map(row => [row.engine, row.verdict])).toEqual([['legacy', 'pass'], ['graph', 'pass']]);
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
}, 60_000);
