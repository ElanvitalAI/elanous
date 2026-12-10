import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';

test('a legacy security escalation reaches the review loop and only a clear review permits signing', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'security-signer-proof-'));
  try {
    const result = await runSimWorldPackInProcess({
      world: 'judging', packRoot: join(import.meta.dir, '../../worlds'),
      only: 'JUD-RETIRED-SECURITY4-SIGN-ROUTE', seed: 1, engine: 'both',
      expectFile: join(import.meta.dir, '../../worlds/sim-world-expect.json'),
      expectBaseFile: null, runDir,
    });
    expect(result.rows.map(row => [row.engine, row.actual, row.verdict, row.diffFirstLine])).toEqual([
      ['legacy', 'pass', 'pass', null], ['graph', 'pass', 'pass', null],
    ]);
  } finally {
    rmSync(runDir, { recursive: true, force: true });
  }
});
