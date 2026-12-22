import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';

test('immune umbrella pack uses the existing inbox and HEAL doors', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'immune-umbrella-'));
  try {
    const packRoot = join(import.meta.dir, '../../worlds');
    const only = 'GOAL-IMMUNE-B-UMBRELLA-0424-PROOF';
    const result = await runSimWorldPackInProcess({
      world: 'supervisors', packRoot, only, seed: 1, engine: 'both', runDir,
      expectFile: join(packRoot, 'expect/supervisors', only + '.json'), expectBaseFile: null,
    });
    expect(result.rows.map(row => [row.engine, row.actual, row.verdict])).toEqual([
      ['legacy', 'pass', 'pass'], ['graph', 'pass', 'pass'],
    ]);
  } finally { rmSync(runDir, { recursive: true, force: true }); }
});
