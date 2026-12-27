import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorldPackInProcess, SIM_WORLD_PACK_ROOT } from '../kernel.js';

test('BRD brain proof runs both scenes through both registered engines', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'brd-proof-'));
  try {
    const { rows } = await runSimWorldPackInProcess({
      world: 'supervisors', only: 'GOAL-FU-MAIN-6B81C360D19E8F397F0E-PROOF', runDir, seed: 1, engine: 'both',
      packRoot: SIM_WORLD_PACK_ROOT, expectBaseFile: null,
      expectFile: join(SIM_WORLD_PACK_ROOT, 'expect/supervisors/GOAL-FU-MAIN-6B81C360D19E8F397F0E-PROOF.json'),
    });
    expect(rows.map(({ engine, actual, verdict }) => [engine, actual, verdict])).toEqual([
      ['legacy', 'pass', 'pass'], ['graph', 'pass', 'pass'],
    ]);
  } finally { rmSync(runDir, { recursive: true, force: true }); }
}, 60_000);
