import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';

test('LAND-REPAIR-49105-REST-REMAINING runs the merged catch-up proof through supervisors', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'land-repair-49105-rest-remaining-'));
  try {
    const packRoot = resolve(import.meta.dir, '../../worlds');
    const out = await runSimWorldPackInProcess({ world: 'supervisors', packRoot,
      only: 'LAND-REPAIR-49105-REST-REMAINING', seed: 1, engine: 'both',
      expectFile: join(packRoot, 'expect/supervisors/LAND-REPAIR-49105-REST-REMAINING.json'), expectBaseFile: null, runDir });
    expect(out.rows.map(r => [r.engine, r.actual, r.verdict])).toEqual([
      ['legacy', 'pass', 'pass'], ['graph', 'pass', 'pass'],
    ]);
  } finally { rmSync(runDir, { recursive: true, force: true }); }
}, 240_000);
