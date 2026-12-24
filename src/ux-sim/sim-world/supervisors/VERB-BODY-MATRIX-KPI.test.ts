import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';

test('VERB-BODY-MATRIX-KPI exercises graph runs verb-matrix on both engines', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'verb-matrix-'));
  const packRoot = resolve(import.meta.dir, '../../worlds');
  try {
    const out = await runSimWorldPackInProcess({
      world: 'supervisors', only: 'VERB-BODY-MATRIX-KPI', seed: 1, engine: 'both', runDir, packRoot,
      expectFile: join(packRoot, 'expect/supervisors/VERB-BODY-MATRIX-KPI.json'), expectBaseFile: null,
    });
    expect(out.rows.map(r => [r.engine, r.actual, r.verdict])).toEqual([
      ['legacy', 'pass', 'pass'], ['graph', 'pass', 'pass'],
    ]);
  } finally { rmSync(runDir, { recursive: true, force: true }); }
}, 180000);
