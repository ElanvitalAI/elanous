import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';

test('landing receipt proof runs through the supervisor world', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'land-54688-'));
  try {
    const packRoot = resolve(import.meta.dir, '../../worlds');
    const out = await runSimWorldPackInProcess({ world: 'supervisors', packRoot,
      only: 'LAND-REPAIR-54688-REST-REMAINING', seed: 1, engine: 'both',
      expectFile: join(packRoot, 'expect/supervisors/land-repair-54688-rest-remaining.json'), expectBaseFile: null, runDir });
    expect(out.rows.map(r => [r.engine, r.actual, r.verdict])).toEqual([
      ['legacy', 'pass', 'pass'], ['graph', 'pass', 'pass'],
    ]);
  } finally { rmSync(runDir, { recursive: true, force: true }); }
});
