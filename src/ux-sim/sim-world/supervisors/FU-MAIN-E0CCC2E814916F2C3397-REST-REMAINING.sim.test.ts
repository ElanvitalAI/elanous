import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorldPackInProcess, SIM_WORLD_PACK_ROOT } from '../kernel.js';

test('supervisors capability routing proof runs through both engines', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'routing-proof-'));
  try {
    const output = await runSimWorldPackInProcess({ world: 'supervisors', packRoot: SIM_WORLD_PACK_ROOT,
      only: 'FU-MAIN-E0CCC2E814916F2C3397-REST-REMAINING', seed: 1, engine: 'both',
      expectFile: join(SIM_WORLD_PACK_ROOT, 'expect/supervisors/FU-MAIN-E0CCC2E814916F2C3397-REST-REMAINING.json'), expectBaseFile: null, runDir: dir });
    expect(output.rows.map(({ engine, actual, verdict }) => [engine, actual, verdict])).toEqual([
      ['legacy', 'pass', 'pass'], ['graph', 'pass', 'pass'],
    ]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
}, 60_000);
