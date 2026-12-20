import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';

const packRoot = join(import.meta.dir, '../../worlds');
const only = 'GOAL-HAND-PLACEMENT-LIVE-LOAD-ROLE-PROOF';
for (const seed of [1, 2]) {
  test(`${only} · seed ${seed}`, async () => {
    const runDir = mkdtempSync(join(tmpdir(), 'sim-hand-placement-'));
    try {
      const out = await runSimWorldPackInProcess({
        world: 'supervisors', packRoot, only, seed, engine: 'both', runDir,
        expectFile: join(packRoot, 'expect/supervisors/hand-placement.json'), expectBaseFile: null,
      });
      expect(out.rows.map(r => [r.engine, r.actual, r.verdict]), out.rows.map(r => r.diffFirstLine).join('\n'))
        .toEqual([['legacy', 'pass', 'pass'], ['graph', 'pass', 'pass']]);
    } finally { rmSync(runDir, { recursive: true, force: true }); }
  });
}
