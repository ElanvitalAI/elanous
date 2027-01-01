import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';

const packRoot = resolve(import.meta.dir, '../../worlds');
const id = 'PROMISE-KEPT-PARTS-KEEP-TO-THEIR-FOLDER';

test('the shipped folder promise stays green for seeds 1..3 on both engines', async () => {
  const root = mkdtempSync(join(tmpdir(), 'parts-folder-scene-'));
  try {
    for (const seed of [1, 2, 3]) {
      const result = await runSimWorldPackInProcess({ world: 'supervisors', only: id, seed, engine: 'both', packRoot,
        expectFile: join(packRoot, 'expect/supervisors', 'promise-kept-parts-keep-to-their-folder.json'), expectBaseFile: null,
        runDir: join(root, String(seed)) });
      expect(result.rows.map(row => [row.engine, row.actual, row.verdict].join(':')).sort()).toEqual([
        'graph:pass:pass', 'legacy:pass:pass',
      ]);
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120_000);
