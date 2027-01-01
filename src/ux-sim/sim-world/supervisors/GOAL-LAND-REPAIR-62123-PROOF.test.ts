import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorldPackInProcess, SIM_WORLD_PACK_ROOT } from '../kernel.js';

test('LAND-REPAIR-62123 proof passes both supervisors engines', async () => {
  const only = 'GOAL-LAND-REPAIR-62123-PROOF';
  const runDir = mkdtempSync(join(tmpdir(), 'land-repair-62123-'));
  try {
    const { rows } = await runSimWorldPackInProcess({
      world: 'supervisors',
      only,
      engine: 'both',
      seed: 1,
      runDir,
      packRoot: SIM_WORLD_PACK_ROOT,
      expectFile: join(SIM_WORLD_PACK_ROOT, 'expect', 'supervisors', only + '.json'),
      expectBaseFile: null,
    });
    expect(rows.map(r => [r.engine, r.actual, r.verdict])).toEqual([
      ['legacy', 'pass', 'pass'],
      ['graph', 'pass', 'pass'],
    ]);
  } finally {
    rmSync(runDir, { recursive: true, force: true });
  }
}, 30_000);
