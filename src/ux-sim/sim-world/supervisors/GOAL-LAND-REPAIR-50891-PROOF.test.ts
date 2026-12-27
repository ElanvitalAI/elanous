import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';

test('PR 50891 mirror and landing proof runs on both engines', async () => {
  const root = resolve(import.meta.dir, '../../worlds');
  const runDir = mkdtempSync(join(tmpdir(), 'land-repair-50891-'));
  try {
    const out = await runSimWorldPackInProcess({
      world: 'supervisors', packRoot: root, only: 'GOAL-LAND-REPAIR-50891-PROOF', seed: 1,
      engine: 'both', expectFile: join(root, 'expect/supervisors/GOAL-LAND-REPAIR-50891-PROOF.json'),
      expectBaseFile: null, runDir,
    });
    expect(out.rows.map(r => [r.engine, r.actual, r.verdict, r.diffFirstLine])).toEqual([
      ['legacy', 'pass', 'pass', null], ['graph', 'pass', 'pass', null],
    ]);
  } finally { rmSync(runDir, { recursive: true, force: true }); }
}, 120_000);
