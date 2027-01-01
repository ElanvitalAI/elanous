import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorldPackInProcess, SIM_WORLD_PACK_ROOT } from '../kernel.js';

test('the terminals local-scope recovery scene passes on both engines', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'fu-main-019867-rest-remaining-'));
  try {
    const { rows } = await runSimWorldPackInProcess({
      world: 'supervisors',
      seed: 1,
      engine: 'both',
      only: 'FU-MAIN-019867C6BC28959DC024-REST-REMAINING',
      runDir,
      packRoot: SIM_WORLD_PACK_ROOT,
      expectFile: join(SIM_WORLD_PACK_ROOT, 'expect/supervisors/FU-MAIN-019867C6BC28959DC024-REST-REMAINING.json'),
      expectBaseFile: null,
    });
    expect(rows.map(row => [row.engine, row.actual, row.verdict, row.diffFirstLine])).toEqual([
      ['legacy', 'pass', 'pass', null],
      ['graph', 'pass', 'pass', null],
    ]);
  } finally {
    rmSync(runDir, { recursive: true, force: true });
  }
}, 60000);
