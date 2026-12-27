import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';

test('screen pictures retire on startup and supervised run', async () => {
  const packRoot = resolve(import.meta.dir, '../../worlds');
  const runDir = mkdtempSync(join(tmpdir(), 'screen-pictures-'));
  try {
    const out = await runSimWorldPackInProcess({ world: 'supervisors', packRoot,
      only: 'SCREEN-PICTURES-OF-A-RUN-GO-AFTER-A-DAY', seed: 1, engine: 'both', runDir,
      expectFile: join(packRoot, 'expect/supervisors/screen-pictures-of-a-run-go-after-a-day.json'), expectBaseFile: null });
    expect(out.rows.map(row => [row.engine, row.actual, row.verdict, row.diffFirstLine])).toEqual([
      ['legacy', 'pass', 'pass', null], ['graph', 'pass', 'pass', null],
    ]);
  } finally { rmSync(runDir, { recursive: true, force: true }); }
});
