import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorldPackInProcess } from '../src/ux-sim/sim-world/kernel.js';

test('LAND-REPAIR-64647 proof runs the lazy Sharp entrypoint through both engines', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'land-repair-64647-'));
  try {
    const root = join(import.meta.dir, '../src/ux-sim/worlds');
    const out = await runSimWorldPackInProcess({
      world: 'supervisors', packRoot: root, only: 'GOAL-LAND-REPAIR-64647-PROOF',
      seed: 1, engine: 'both', expectFile: join(root, 'expect/supervisors/GOAL-LAND-REPAIR-64647-PROOF.json'),
      expectBaseFile: null, runDir,
    });
    expect(out.rows.map(row => [row.engine, row.actual, row.verdict]), JSON.stringify(out.rows)).toEqual([
      ['legacy', 'pass', 'pass'], ['graph', 'pass', 'pass'],
    ]);
  } finally {
    rmSync(runDir, { recursive: true, force: true });
  }
  // source: #64647
}, 240_000);
