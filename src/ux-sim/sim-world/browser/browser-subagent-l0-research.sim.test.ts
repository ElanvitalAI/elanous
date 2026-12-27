import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorldPackInProcess, SIM_WORLD_PACK_ROOT } from '../kernel.js';

for (const id of ['GOAL-BROWSER-SUBAGENT-L0-RESEARCH-DOOR-PROOF', 'BROWSER-SUBAGENT-L0-WRITE-REFUSED', 'BROWSER-SUBAGENT-L0-UNTRUSTED-PAGE']) {
  for (const seed of [1, 2, 3]) test(`${id} seed ${seed}`, async () => {
    const runDir = mkdtempSync(join(tmpdir(), 'browser-l0-'));
    try {
      const result = await runSimWorldPackInProcess({ world: 'browser', seed, engine: 'both', only: id,
        runDir, packRoot: SIM_WORLD_PACK_ROOT,
        expectFile: join(SIM_WORLD_PACK_ROOT, 'sim-world-expect.json'), expectBaseFile: null });
      expect(result.rows.map(row => ({ verdict: row.verdict, diff: row.diffFirstLine }))).toEqual([
        { verdict: 'pass', diff: null }, { verdict: 'pass', diff: null },
      ]);
    } finally { rmSync(runDir, { recursive: true, force: true }); }
  });
}
