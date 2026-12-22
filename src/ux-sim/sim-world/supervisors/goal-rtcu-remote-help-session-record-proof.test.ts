import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';

const packRoot = resolve(import.meta.dir, '../../worlds');
test.each([1, 2])('Remote support recording and receipt, seed %i', async seed => {
  const runDir = mkdtempSync(join(tmpdir(), 'remote-help-proof-'));
  try {
    const out = await runSimWorldPackInProcess({ world: 'supervisors', packRoot,
      only: 'GOAL-RTCU-REMOTE-HELP-SESSION-RECORD-PROOF', seed, engine: 'both', runDir,
      expectFile: join(packRoot, 'expect/supervisors/goal-rtcu-remote-help-session-record-proof.json'),
      expectBaseFile: null });
    expect(out.rows.map(row => [row.engine, row.actual, row.verdict, row.diffFirstLine])).toEqual([
      ['legacy', 'pass', 'pass', null], ['graph', 'pass', 'pass', null],
    ]);
  } finally { rmSync(runDir, { recursive: true, force: true }); }
});
