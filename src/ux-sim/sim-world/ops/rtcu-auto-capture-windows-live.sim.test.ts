import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

for (const seed of [1, 2, 3]) {
  test(`Windows live capture ledger is green for seed ${seed}`, async () => {
    const stateRoot = mkdtempSync(join(tmpdir(), `rtcu-auto-capture-${seed}-`));
    try {
      const summary = await runSimWorlds({
        worldId: 'ops', only: 'RTCU-AUTO-CAPTURE-WINDOWS-LIVE',
        engine: 'legacy', seed, stateRoot, runId: `rtcu-auto-capture-${seed}`,
        expectBaseFile: null, isolate: 'inline',
      });
      expect(summary.scenarios.map(s => [s.verdict, s.diffFirstLine])).toEqual([['pass', null]]);
      expect(summary.ok).toBe(true);
    } finally {
      rmSync(stateRoot, { recursive: true, force: true });
    }
  }, 60000);
}
