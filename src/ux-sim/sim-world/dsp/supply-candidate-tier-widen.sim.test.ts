import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

const cases = [
  ...[1, 2, 3].map(seed => ({ worldId: 'dsp' as const, scenario: 'SUPPLY-CANDIDATE-TIER-WIDEN', seed })),
  { worldId: 'supervisors' as const, scenario: 'SUPPLY-REFILL-ROWS-VIA-VERIFY', seed: 1 },
];

for (const { worldId, scenario, seed } of cases) {
  test(`${worldId}/${scenario} (seed ${seed})`, async () => {
    const stateRoot = mkdtempSync(join(tmpdir(), 'dsp-tier-widen-'));
    try {
      const result = await runSimWorlds({
        worldId,
        seed,
        engine: 'both',
        only: scenario,
        stateRoot,
        runId: `${scenario.toLowerCase()}-s${seed}`,
        expectBaseFile: null,
        isolate: 'inline',
      });
      expect(result.scenarios.flatMap(row => row.diffFirstLine ? [row.diffFirstLine] : [])).toEqual([]);
      expect(result.scenarios.map(row => [row.engine, row.scenario, row.verdict, row.observedReason]))
        .toEqual([
          ['legacy', scenario, 'pass', null],
          ['graph', scenario, 'pass', null],
        ]);
    } finally {
      rmSync(stateRoot, { recursive: true, force: true });
    }
  }, 60_000);
}
