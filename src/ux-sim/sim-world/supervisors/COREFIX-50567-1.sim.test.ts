import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';

const root = resolve(import.meta.dir, '../../worlds');
test('COREFIX-50567-1 registered scene is green on both engines', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'sim-50567-'));
  try {
    const out = await runSimWorldPackInProcess({
      world: 'supervisors', packRoot: root, only: 'COREFIX-50567-1', seed: 1,
      engine: 'both', expectFile: join(root, 'expect/supervisors/COREFIX-50567-1.json'),
      expectBaseFile: null, runDir,
    });
    expect(out.rows.map((r) => [r.engine, r.actual, r.verdict, r.diffFirstLine])).toEqual([
      ['legacy', 'pass', 'pass', null], ['graph', 'pass', 'pass', null],
    ]);
  } finally { rmSync(runDir, { recursive: true, force: true }); }
});
