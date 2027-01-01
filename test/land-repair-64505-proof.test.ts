import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorldPackInProcess } from '../src/ux-sim/sim-world/kernel.js';

test('automation rules repair proof runs through both simulation engines', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'land-repair-64505-'));
  try {
    const root = join(import.meta.dir, '../src/ux-sim/worlds');
    const out = await runSimWorldPackInProcess({
      world: 'supervisors', packRoot: root, only: 'GOAL-LAND-REPAIR-64505-PROOF',
      seed: 1, engine: 'both', expectFile: join(root, 'expect/supervisors/GOAL-LAND-REPAIR-64505-PROOF.json'),
      expectBaseFile: null, runDir,
    });
    expect(out.rows.map(row => [row.engine, row.actual, row.verdict]), JSON.stringify(out.rows)).toEqual([
      ['legacy', 'pass', 'pass'], ['graph', 'pass', 'pass'],
    ]);
  } finally {
    rmSync(runDir, { recursive: true, force: true });
  }
// source: #64505
}, 240_000);
