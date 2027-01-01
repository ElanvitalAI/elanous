import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';

const scenarioId = 'GOAL-FU-MAIN-8D1B7730C6146B81C415-PROOF';

test('FU-MAIN-8D1B7730C6146B81C415 proof runs through the supervisors pack on both engines', async () => {
  const runDir = mkdtempSync(join(process.env.TMPDIR ?? '/tmp', 'fu-main-8d1b7730-'));
  const packRoot = resolve(import.meta.dir, '../../worlds');
  try {
    const result = await runSimWorldPackInProcess({
      world: 'supervisors',
      packRoot,
      only: scenarioId,
      seed: 1,
      engine: 'both',
      expectFile: join(packRoot, 'expect/supervisors/goal-fu-main-8d1b7730c6146b81c415-proof.json'),
      expectBaseFile: null,
      runDir,
    });
    expect(result.rows.map(row => [row.engine, row.actual, row.verdict])).toEqual([
      ['legacy', 'pass', 'pass'],
      ['graph', 'pass', 'pass'],
    ]);
  } finally {
    rmSync(runDir, { recursive: true, force: true });
  }
}, 240_000);
