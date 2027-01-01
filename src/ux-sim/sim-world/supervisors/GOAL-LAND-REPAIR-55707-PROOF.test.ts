import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';
test('readiness repair passes both engines', async () => {
 const packRoot = join(import.meta.dir, '../../worlds');
 const runDir = mkdtempSync(join(tmpdir(), 'repair-55707-'));
 try {
  const r = await runSimWorldPackInProcess({ world: 'supervisors', only: 'GOAL-LAND-REPAIR-55707-PROOF', packRoot, runDir, seed: 1, engine: 'both', expectFile: join(packRoot, 'expect/supervisors/GOAL-LAND-REPAIR-55707-PROOF.json'), expectBaseFile: null });
  expect(r.rows.map(row => [row.engine, row.actual, row.verdict, row.diffFirstLine])).toEqual([['legacy', 'pass', 'pass', null], ['graph', 'pass', 'pass', null]]);
 } finally { rmSync(runDir, { recursive: true, force: true }); }
}, 120_000); // 출처: both engines execute the readiness scenario.
