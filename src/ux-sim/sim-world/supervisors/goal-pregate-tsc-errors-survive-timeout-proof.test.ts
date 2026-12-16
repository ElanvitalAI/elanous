import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';

const packRoot = resolve(import.meta.dir, '../../worlds');

test('GOAL-PREGATE-TSC-ERRORS-SURVIVE-TIMEOUT-PROOF keeps interrupted checker diagnostics and retries only infra', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'sim-pregate-tsc-'));
  try {
    const out = await runSimWorldPackInProcess({
      world: 'supervisors',
      packRoot,
      only: 'GOAL-PREGATE-TSC-ERRORS-SURVIVE-TIMEOUT-PROOF',
      seed: 1,
      engine: 'both',
      expectFile: join(packRoot, 'expect/supervisors/goal-pregate-tsc-errors-survive-timeout-proof.json'),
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
