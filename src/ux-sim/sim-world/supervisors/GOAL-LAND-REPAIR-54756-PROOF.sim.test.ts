import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';
import { passedRecoveryCheck } from './GOAL-FU-MAIN-F1F05850E15C1D9EDC3A-PROOF.js';

test('recovery check rejects missing, failed, and interrupted test results', () => {
  expect(passedRecoveryCheck({ status: 0 }, '1 pass\n0 fail')).toBe(true);
  expect(passedRecoveryCheck({ status: 0 }, '')).toBe(false);
  expect(passedRecoveryCheck({ status: 0 }, '0 pass\n0 fail')).toBe(false);
  expect(passedRecoveryCheck({ status: 0 }, '1 pass\n1 fail')).toBe(false);
  expect(passedRecoveryCheck({ status: 1 }, '1 pass\n0 fail')).toBe(false);
  expect(passedRecoveryCheck({ status: null }, '1 pass\n0 fail')).toBe(false);
  expect(passedRecoveryCheck({ status: 0, error: new Error('timeout') }, '1 pass\n0 fail')).toBe(false);
});

test('PR 54756 repair proof runs on both engines', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'land-repair-54756-'));
  const packRoot = resolve(import.meta.dir, '../../worlds');
  try {
    const result = await runSimWorldPackInProcess({
      world: 'supervisors',
      packRoot,
      only: 'GOAL-LAND-REPAIR-54756-PROOF',
      seed: 1,
      engine: 'both',
      expectFile: join(packRoot, 'expect/supervisors/GOAL-LAND-REPAIR-54756-PROOF.json'),
      expectBaseFile: null,
      runDir,
    });
    expect(result.rows.map(row => [row.engine, row.actual, row.verdict])).toEqual([
      ['legacy', 'pass', 'pass'],
      ['graph', 'pass', 'pass'],
    ]);
  } finally {
    rmSync(runDir, { recursive: true, force: true });
  }
}, 240000);
