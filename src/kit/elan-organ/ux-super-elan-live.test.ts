import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../../ux-sim/sim-world/kernel.js';

for (const scene of ['ELAN-ORGAN-RELEASE-LEDGER-DEVICE', 'UX-SUPER-ELAN-LIVE-PROOF']) {
  test(`elan-organ/${scene}`, async () => {
    const stateRoot = mkdtempSync(join(tmpdir(), 'ux-super-'));
    try {
      const result = await runSimWorlds({
        worldId: 'elan-organ', engine: 'graph', seed: 1, only: scene, stateRoot,
        runId: 'ux-super-elan-live', expectBaseFile: null, isolate: 'inline',
      });
      expect(result.scenarios.map(row => [row.scenario, row.verdict, row.diffFirstLine])).toEqual([
        [scene, 'pass', null],
      ]);
    } finally {
      rmSync(stateRoot, { recursive: true, force: true });
    }
  }, 120_000);
}
