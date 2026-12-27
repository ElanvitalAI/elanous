import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';

for (const seed of [1, 2]) test(`login-free repair continuation seed ${seed}`, async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'repair-no-login-'));
  const packRoot = resolve(import.meta.dir, '../../worlds');
  try {
    const result = await runSimWorldPackInProcess({ world: 'supervisors', packRoot, only: 'REPAIR-NEEDS-NO-LOGIN-SERVER', seed, engine: 'both',
      expectFile: join(packRoot, 'expect/supervisors/REPAIR-NEEDS-NO-LOGIN-SERVER.json'), expectBaseFile: null, runDir });
    expect(result.rows.map(row => [row.engine, row.actual, row.verdict, row.diffFirstLine])).toEqual([
      ['legacy', 'pass', 'pass', null], ['graph', 'pass', 'pass', null],
    ]);
  } finally { rmSync(runDir, { recursive: true, force: true }); }
}, 180_000);
