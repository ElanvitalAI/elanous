import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';

const packRoot = resolve(import.meta.dir, '../../worlds');

test('GOAL-M5-SPOT-PREEMPT-REHIRE-PROOF replaces an interrupted body once', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'sim-spot-rehire-'));
  try {
    const out = await runSimWorldPackInProcess({
      world: 'supervisors',
      packRoot,
      only: 'GOAL-M5-SPOT-PREEMPT-REHIRE-PROOF',
      seed: 1,
      engine: 'both',
      expectFile: join(packRoot, 'expect/supervisors/goal-m5-spot-preempt-rehire-proof.json'),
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
