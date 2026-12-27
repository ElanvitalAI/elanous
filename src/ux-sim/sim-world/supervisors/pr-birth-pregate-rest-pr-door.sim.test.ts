import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';

test('PR-BIRTH-PREGATE-REST-PR-DOOR preserves a head submitted during list refresh', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'pr-birth-pregate-rest-pr-door-'));
  const packRoot = join(import.meta.dir, '../../worlds');
  try {
    const result = await runSimWorldPackInProcess({
      world: 'supervisors',
      packRoot,
      only: 'PR-BIRTH-PREGATE-REST-PR-DOOR',
      seed: 1,
      engine: 'both',
      expectFile: join(packRoot, 'expect/supervisors/pr-birth-pregate-rest-pr-door.json'),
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
});
