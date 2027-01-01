import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';

const scenarioId = 'GOAL-FU-MAIN-962F9EDA2D05E7580A3C-PROOF';

test('PR #61875 repair proof runs through the supervisors pack on both engines', async () => {
  const runDir = mkdtempSync(join(process.env.TMPDIR ?? '/tmp', 'land-repair-61875-'));
  const packRoot = resolve(import.meta.dir, '../../worlds');
  try {
    const result = await runSimWorldPackInProcess({
      world: 'supervisors', packRoot, only: scenarioId,
      seed: 1, engine: 'both', expectFile: join(packRoot, 'expect/supervisors/goal-fu-main-962f9eda2d05e7580a3c-proof.json'),
      expectBaseFile: null, runDir,
    });
    expect(result.rows.map(row => [row.engine, row.actual, row.verdict])).toEqual([
      ['legacy', 'pass', 'pass'], ['graph', 'pass', 'pass'],
    ]);
  } finally { rmSync(runDir, { recursive: true, force: true }); }
}, 240_000);
