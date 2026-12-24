import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';

const worlds = resolve(import.meta.dir, '../../worlds');
for (const seed of [1, 2, 3, 4, 5]) {
  test(`CELL-REVIEW-READ-BY-JUDGE-FAULTS seed ${seed}: both judge entrances reject false green`, async () => {
    const runDir = mkdtempSync(join(tmpdir(), 'cell-review-faults-test-'));
    try {
      const out = await runSimWorldPackInProcess({ world: 'judge', packRoot: worlds, only: 'CELL-REVIEW-READ-BY-JUDGE-FAULTS',
        seed, engine: 'both', expectFile: join(worlds, 'expect/judge/CELL-REVIEW-READ-BY-JUDGE-FAULTS.json'), expectBaseFile: null, runDir });
      expect(out.rows.map(r => ({ engine: r.engine, actual: r.actual, verdict: r.verdict, diff: r.diffFirstLine }))).toEqual([
        { engine: 'legacy', actual: 'pass', verdict: 'pass', diff: null },
        { engine: 'graph', actual: 'pass', verdict: 'pass', diff: null },
      ]);
    } finally { rmSync(runDir, { recursive: true, force: true }); }
  }, 60_000);
}
