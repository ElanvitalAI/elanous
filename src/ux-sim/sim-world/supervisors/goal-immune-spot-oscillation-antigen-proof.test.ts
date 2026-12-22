import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';

const packRoot = resolve(import.meta.dir, '../../worlds');

for (const id of ["GOAL-IMMUNE-SPOT-OSCILLATION-ANTIGEN-PROOF", "IMMUNE-SPOT-OSCILLATION-DUPLICATE", "IMMUNE-SPOT-OSCILLATION-STALE"]) test(id, async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'sim-spot-osc-'));
  try {
    const out = await runSimWorldPackInProcess({
      world: 'supervisors',
      packRoot,
      only: id,
      seed: 1,
      engine: 'both',
      expectFile: join(packRoot, 'expect/supervisors/goal-immune-spot-oscillation-antigen-proof.json'),
      expectBaseFile: null,
      runDir,
    });
    expect(out.rows.map((row) => [row.engine, row.actual, row.verdict, row.diffFirstLine])).toEqual([
      ['legacy', 'pass', 'pass', null],
      ['graph', 'pass', 'pass', null],
    ]);
  } finally {
    rmSync(runDir, { recursive: true, force: true });
  }
});
