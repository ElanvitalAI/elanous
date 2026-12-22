import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';

test.each(['GOAL-BROWSER-HARNESS-CHILD-DOOR-PROOF', 'GOAL-BROWSER-DEFAULT-TOOL-PROOF'])('%s', async (id) => {
  const runDir = mkdtempSync(join(tmpdir(), 'browser-child-proof-'));
  const packRoot = resolve(import.meta.dir, '../../worlds');
  try {
    const result = await runSimWorldPackInProcess({
      world: 'supervisors', packRoot, only: id,
      seed: 1, engine: 'both', runDir, expectBaseFile: null,
      expectFile: join(packRoot, `expect/supervisors/${id}.json`),
    });
    expect(result.rows.map(row => [row.engine, row.actual, row.verdict, row.diffFirstLine])).toEqual([
      ['legacy', 'pass', 'pass', null], ['graph', 'pass', 'pass', null],
    ]);
  } finally { rmSync(runDir, { recursive: true, force: true }); }
});
