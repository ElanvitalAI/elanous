import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';

for (const scenario of ['VERB-BODY-MATRIX-KPI', 'FINDING-REPAIR-VERB-BODY-MATRIX-KPI']) {
  for (const seed of [1, 2, 3]) test(`${scenario} seed ${seed}`, async () => {
    const runDir = mkdtempSync(join(tmpdir(), 'matrix-repair-'));
    const packRoot = resolve(import.meta.dir, '../../worlds');
    try {
      const out = await runSimWorldPackInProcess({
        world: 'supervisors', only: scenario, seed, engine: 'both', runDir, packRoot,
        expectFile: join(packRoot, `expect/supervisors/${scenario}.json`), expectBaseFile: null,
      });
      for (const row of out.rows) {
        expect({ actual: row.actual, verdict: row.verdict, row }).toMatchObject({ actual: 'pass', verdict: 'pass' });
      }
      expect(out.rows.length).toBe(2);
    } finally { rmSync(runDir, { recursive: true, force: true }); }
  }, 180000);
}
