import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('registered spot prebuilt scene runs through the supervisors world', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'spot-prebuilt-proof-'));
  try {
    const result = await runSimWorlds({
      worldId: 'supervisors', seed: 1, engine: 'legacy', only: 'SPOT-TOOLS-PREBUILT',
      expectBaseFile: null, isolate: 'inline', stateRoot, runId: 'spot-prebuilt-proof',
    });
    expect(result.scenarios.map(row => [row.scenario, row.verdict, row.diffFirstLine])).toEqual([
      ['SPOT-TOOLS-PREBUILT', 'pass', null],
    ]);
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
}, 120_000);
