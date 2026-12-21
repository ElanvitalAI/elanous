import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';

test('GOAL-HETERO-M1-LIVE-VERB-RUNS-PROOF reads graph runs verb-matrix --m1 on both engines', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'verb-m1-'));
  const packRoot = resolve(import.meta.dir, '../../worlds');
  try {
    const out = await runSimWorldPackInProcess({
      world: 'graph', only: 'GOAL-HETERO-M1-LIVE-VERB-RUNS-PROOF', seed: 1, engine: 'both', runDir, packRoot,
      expectFile: join(packRoot, 'expect/graph/hetero-m1-live-verb-runs.json'), expectBaseFile: null,
    });
    expect(out.rows.map(r => [r.engine, r.actual, r.verdict])).toEqual([
      ['legacy', 'pass', 'pass'], ['graph', 'pass', 'pass'],
    ]);
  } finally { rmSync(runDir, { recursive: true, force: true }); }
}, 30000);
