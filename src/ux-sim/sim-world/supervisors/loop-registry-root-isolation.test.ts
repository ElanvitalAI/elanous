import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';

const packRoot = resolve(import.meta.dir, '../../worlds');
for (const id of ['LOOP-ROOT-INVALID-ISOLATED', 'LOOP-ROOT-ALL-VALID', 'LOOP-ROOT-EVENT']) {
  test(`${id} passes three seeds`, async () => {
    const root = mkdtempSync(join(tmpdir(), 'loop-root-scene-'));
    try {
      for (const seed of [1, 2, 3]) {
        const out = await runSimWorldPackInProcess({ world: 'supervisors', packRoot, only: id, seed, engine: 'legacy',
          expectFile: join(packRoot, 'expect/supervisors/loop-registry-root-isolation.json'), expectBaseFile: null,
          runDir: join(root, `${id}-${seed}`) });
        expect(out.rows.map(row => [row.engine, row.actual, row.verdict, row.diffFirstLine])).toEqual([['legacy', 'pass', 'pass', null]]);
      }
    } finally { rmSync(root, { recursive: true, force: true }); }
  }, 180_000);
}
