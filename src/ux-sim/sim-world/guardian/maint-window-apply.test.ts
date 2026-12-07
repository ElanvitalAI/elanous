import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';

test('GUARDIAN-MAINT-WINDOW-APPLY passes the registered cutover scene in both engines', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'guardian-cutover-'));
  const packRoot = resolve(import.meta.dir, '../../worlds');
  try {
    const result = await runSimWorldPackInProcess({
      world: 'guardian', only: 'GUARDIAN-MAINT-WINDOW-APPLY', seed: 1, engine: 'both',
      packRoot, expectFile: join(packRoot, 'expect/guardian/maint-window-apply.json'), expectBaseFile: null, runDir,
    });
    expect(result.rows.map(row => ({ actual: row.actual, verdict: row.verdict, diff: row.diffFirstLine }))).toEqual([
      { actual: 'pass', verdict: 'pass', diff: null },
      { actual: 'pass', verdict: 'pass', diff: null },
    ]);
  } finally {
    rmSync(runDir, { recursive: true, force: true });
  }
});
