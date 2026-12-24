import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';

test('GOAL-M5-VERB-BODY-MATRIX-DASH-PROOF exercises graph verb-matrix on both engines', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'm5-verb-matrix-'));
  const packRoot = resolve(import.meta.dir, '../../worlds');
  try {
    const out = await runSimWorldPackInProcess({
      world: 'supervisors', only: 'GOAL-M5-VERB-BODY-MATRIX-DASH-PROOF', seed: 1, engine: 'both', runDir, packRoot,
      expectFile: join(packRoot, 'expect/supervisors/GOAL-M5-VERB-BODY-MATRIX-DASH-PROOF.json'), expectBaseFile: null,
    });
    expect(out.rows.map(r => [r.engine, r.actual, r.verdict])).toEqual([
      ['legacy', 'pass', 'pass'], ['graph', 'pass', 'pass'],
    ]);
  } finally { rmSync(runDir, { recursive: true, force: true }); }
}, 180000);
