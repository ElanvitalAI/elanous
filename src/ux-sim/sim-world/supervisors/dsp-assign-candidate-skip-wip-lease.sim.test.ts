import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

for (const seed of [1, 2, 3, 4, 5]) {
  test(`supervisors/DSP-ASSIGN-CANDIDATE-SKIP-WIP-LEASE passes on seed ${seed}`, async () => {
    const stateRoot = mkdtempSync(join(tmpdir(), 'dsp-assign-candidate-filter-'));
    try {
      const result = await runSimWorlds({
        worldId: 'supervisors',
        seed,
        engine: 'both',
        only: 'DSP-ASSIGN-CANDIDATE-SKIP-WIP-LEASE',
        stateRoot,
        runId: `dsp-assign-candidate-filter-s${seed}`,
        expectBaseFile: null,
        isolate: 'inline',
      });
      expect(result.scenarios.map(row => [row.engine, row.scenario, row.verdict, row.observedReason]))
        .toEqual([
          ['legacy', 'DSP-ASSIGN-CANDIDATE-SKIP-WIP-LEASE', 'pass', null],
          ['graph', 'DSP-ASSIGN-CANDIDATE-SKIP-WIP-LEASE', 'pass', null],
        ]);
    } finally {
      rmSync(stateRoot, { recursive: true, force: true });
    }
  }, 60_000);
}
