import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('ELS-ORCH-TA-WORKER-FU-FB9D42F5 closes a failed run and posts its correlated receipt', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'sim-ta-worker-failure-'));
  try {
    for (const seed of [1, 2, 3, 4, 5]) {
      const result = await runSimWorlds({
        worldId: 'worker',
        only: 'W-TA-WORKER-FAILURE',
        seed,
        engine: 'both',
        stateRoot,
        runId: `ta-worker-failure-${seed}`,
        expectBaseFile: null,
        isolate: 'inline',
      });
      expect(result.scenarios.map(({ scenario, engine, verdict, diffFirstLine }) => ({
        scenario, engine, verdict, ...(diffFirstLine ? { diffFirstLine } : {}),
      })).sort((a, b) => a.engine.localeCompare(b.engine))).toEqual([
        { scenario: 'W-TA-WORKER-FAILURE', engine: 'graph', verdict: 'pass' },
        { scenario: 'W-TA-WORKER-FAILURE', engine: 'legacy', verdict: 'pass' },
      ]);
      expect(result.ok).toBe(true);
    }
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
});
