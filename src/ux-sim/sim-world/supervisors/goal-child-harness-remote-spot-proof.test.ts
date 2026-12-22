import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';

const packRoot = resolve(import.meta.dir, '../../worlds');

for (const suffix of ['PROOF', 'MISSING', 'THROWS']) test(`CHILD-HARNESS-REMOTE-SPOT ${suffix}`, async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'sim-spot-rehire-'));
  try {
    const out = await runSimWorldPackInProcess({
      world: 'supervisors',
      packRoot,
      only: `GOAL-CHILD-HARNESS-REMOTE-SPOT-${suffix}`,
      seed: 1,
      engine: 'both',
      expectFile: join(packRoot, 'expect/supervisors/goal-child-harness-remote-spot-proof.json'),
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
