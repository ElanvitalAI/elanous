import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorldPackInProcess, SIM_WORLD_PACK_ROOT } from '../kernel.js';

for (const seed of [1, 2]) test(`KPI-HEART-COUNTS-RIGHT seed ${seed}`, async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'heart-scene-'));
  try {
    const result = await runSimWorldPackInProcess({ world: 'supervisors', packRoot: SIM_WORLD_PACK_ROOT,
      only: 'KPI-HEART-COUNTS-RIGHT', seed, engine: 'both', runDir,
      expectFile: join(SIM_WORLD_PACK_ROOT, 'expect/supervisors/KPI-HEART-COUNTS-RIGHT.json'), expectBaseFile: null });
    expect(result.rows.map(row => [row.actual, row.verdict, row.diffFirstLine])).toEqual([['pass', 'pass', null], ['pass', 'pass', null]]);
  } finally { rmSync(runDir, { recursive: true, force: true }); }
}, 60000);
