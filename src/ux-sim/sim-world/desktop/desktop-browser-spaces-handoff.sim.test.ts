import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorldPackInProcess, SIM_WORLD_PACK_ROOT } from '../kernel.js';

for (const only of ['DESKTOP-BROWSER-SPACES-HANDOFF', 'ELANOUS-BROWSER-MULTI-SPACES']) {
  test(only, async () => {
    const runDir = mkdtempSync(join(tmpdir(), 'desktop-browser-spaces-'));
    try {
      const output = await runSimWorldPackInProcess({
        world: 'desktop',
        packRoot: SIM_WORLD_PACK_ROOT,
        only,
        seed: 1,
        engine: 'legacy',
        expectFile: join(SIM_WORLD_PACK_ROOT, 'expect/desktop/desktop-browser-spaces-handoff.json'),
        expectBaseFile: null,
        runDir,
      });
      expect(output.rows.map(({ actual, verdict, diffFirstLine }) => ({ actual, verdict, diffFirstLine }))).toEqual([
        { actual: 'pass', verdict: 'pass', diffFirstLine: null },
      ]);
    } finally {
      rmSync(runDir, { recursive: true, force: true });
    }
  }, 15_000);
}
