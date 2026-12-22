import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';

const packRoot = resolve(import.meta.dir, '../../worlds');
const goal = 'GOAL-RTCU-SCREEN-RECORD-STORAGE-RETENTION-PROOF';
test.each([goal, goal + '-WRITER', goal + '-DAMAGED'])('%s', async only => {
  const runDir = mkdtempSync(join(tmpdir(), 'screen-retention-'));
  try {
    const out = await runSimWorldPackInProcess({ world: 'supervisors', packRoot,
      only, seed: 1, engine: 'both', runDir,
      expectFile: join(packRoot, 'expect/supervisors/goal-rtcu-screen-record-storage-retention-proof.json'),
      expectBaseFile: null });
    expect(out.rows.map(row => [row.engine, row.actual, row.verdict, row.diffFirstLine])).toEqual([
      ['legacy', 'pass', 'pass', null], ['graph', 'pass', 'pass', null],
    ]);
  } finally { rmSync(runDir, { recursive: true, force: true }); }
});
