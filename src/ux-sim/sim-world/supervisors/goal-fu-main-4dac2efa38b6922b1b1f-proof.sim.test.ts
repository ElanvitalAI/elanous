import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'bun:test';
import { runSimWorlds } from '../kernel.js';

test('FU-MAIN-4DAC2EFA38B6922B1B1F runs the recorded proof through the pack', async () => {
  const root = mkdtempSync(join(tmpdir(), 'fu-main-4dac-'));
  try {
    const result = await runSimWorlds({ worldId: 'supervisors', seed: 1, engine: 'graph', only: 'GOAL-FU-MAIN-4DAC2EFA38B6922B1B1F-PROOF', stateRoot: root, runId: 'fu-main-4dac', expectBaseFile: null, isolate: 'inline' });
    expect(result.scenarios.map((row) => [row.expected, row.actual, row.verdict])).toEqual([['green', 'pass', 'pass']]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 240_000);
