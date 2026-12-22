import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorldPackInProcess, SIM_WORLD_PACK_ROOT } from '../kernel.js';

for (const [world, only, expectation] of [
  ['desktop', 'COEVO-BROWSER-SCREEN-HANDOFF', 'coevo-browser-screen-handoff'],
  ['supervisors', 'GOAL-COEVO-BROWSER-SCREEN-HANDOFF-LIVE-PROOF', 'GOAL-COEVO-BROWSER-SCREEN-HANDOFF-LIVE-PROOF'],
]) {
  test(`${world}/${only}: two live boundaries`, async () => {
    const runDir = mkdtempSync(join(tmpdir(), 'handoff-live-'));
    try {
      const result = await runSimWorldPackInProcess({
        world: world!, only, packRoot: SIM_WORLD_PACK_ROOT, seed: 1, engine: 'legacy',
        expectFile: join(SIM_WORLD_PACK_ROOT, `expect/${world}/${expectation}.json`),
        expectBaseFile: null, runDir,
      });
      expect(result.rows.map(({ actual, verdict, diffFirstLine }) => ({ actual, verdict, diffFirstLine })))
        .toEqual([{ actual: 'pass', verdict: 'pass', diffFirstLine: null }]);
    } finally {
      rmSync(runDir, { recursive: true, force: true });
    }
  }, 20_000);
}
