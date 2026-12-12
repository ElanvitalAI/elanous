import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';

const packRoot = resolve(import.meta.dir, '../../worlds');
for (const seed of [1, 2, 3]) { // Source: SPACE-AS-CANVAS-SCOPE contract proof_budget.seeds
  test(`SPACE-AS-CANVAS-SCOPE seed ${seed}`, async () => {
    const root = mkdtempSync(join(tmpdir(), 'space-scene-'));
    try {
      const result = await runSimWorldPackInProcess({ world: 'graph', only: 'SPACE-AS-CANVAS-SCOPE', seed, engine: 'graph', packRoot, expectFile: join(packRoot, 'expect/graph/space-as-canvas-scope.json'), expectBaseFile: null, runDir: root });
      expect(result.rows.map(row => `${row.actual}:${row.verdict}`)).toEqual(['pass:pass']);
    } finally { rmSync(root, { recursive: true, force: true }); }
  }, 120_000);
}
