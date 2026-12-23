import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { runSimWorlds } from '../kernel.js';

test('M5-STAGE-P50-WEEKLY-TABLE SimKit scene passes both legacy and graph engines', async () => {
  const stateRoot = mkdtempSync(`${tmpdir()}/sim-m5-stage-p50-`);
  try {
    for (const engine of ['legacy', 'graph'] as const) {
      const result = await runSimWorlds({
        worldId: 'ops',
        only: 'M5-STAGE-P50-WEEKLY-TABLE',
        seed: 1,
        engine,
        stateRoot,
        runId: `m5-stage-p50-${engine}`,
        expectBaseFile: null,
        isolate: 'inline',
      });
      expect(result.scenarios.map(row => [row.scenario, row.verdict])).toEqual([
        ['M5-STAGE-P50-WEEKLY-TABLE', 'pass'],
      ]);
    }
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
}, 30_000);
