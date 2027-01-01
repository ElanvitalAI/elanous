import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';

test('host repair landing proof runs in both simulation engines', async () => {
  const root = resolve(import.meta.dir, '../../worlds');
  const runDir = mkdtempSync(join(tmpdir(), 'land-repair-56109-'));
  try {
    const out = await runSimWorldPackInProcess({ world: 'supervisors', packRoot: root, only: 'GOAL-LAND-REPAIR-56109-PROOF', seed: 1,
      engine: 'both', expectFile: join(root, 'expect/supervisors/GOAL-LAND-REPAIR-56109-PROOF.json'), expectBaseFile: null, runDir });
    expect(out.rows.map(r => [r.engine, r.actual, r.diffFirstLine])).toEqual([
      ['legacy', 'pass', null], ['graph', 'pass', null],
    ]);
  } finally { rmSync(runDir, { recursive: true, force: true }); }
});
