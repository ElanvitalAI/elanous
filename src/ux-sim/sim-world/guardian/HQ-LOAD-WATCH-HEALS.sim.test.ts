import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorldPackInProcess, SIM_WORLD_PACK_ROOT } from '../kernel.js';

test('HQ-LOAD-WATCH-HEALS: HQ is relieved, judged and given back', async () => {
  for (const seed of [1, 2]) {
    const runDir = mkdtempSync(join(tmpdir(), `hq-load-watch-heals-s${seed}-`));
    try {
      const { rows } = await runSimWorldPackInProcess({ world: 'guardian', only: 'HQ-LOAD-WATCH-HEALS', runDir, seed, engine: 'legacy', packRoot: SIM_WORLD_PACK_ROOT,
        expectBaseFile: null, expectFile: join(SIM_WORLD_PACK_ROOT, 'expect/guardian/HQ-LOAD-WATCH-HEALS.json') });
      expect(rows.map(row => [row.verdict, row.diffFirstLine])).toEqual([['pass', null]]);
    } finally { rmSync(runDir, { recursive: true, force: true }); }
  }
}, 60_000);
