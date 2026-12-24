import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorlds } from '../kernel.js';
import { isNamedTestPass } from './GOAL-FU-MAIN-D1E22840DEA72C98CF12-PROOF.js';

test('named regression result rejects failed, empty, and missing test output', () => {
  const output = ' 1 pass\n 0 fail\nRan 1 test across 1 file. [1s]';
  expect(isNamedTestPass(0, output)).toBe(true);
  expect(isNamedTestPass(1, output)).toBe(false);
  expect(isNamedTestPass(null, output)).toBe(false);
  expect(isNamedTestPass(0, '')).toBe(false);
  expect(isNamedTestPass(0, ' 0 pass\n 0 fail\nRan 0 tests across 1 file.')).toBe(false);
  expect(isNamedTestPass(0, ' 1 pass\n 1 fail\nRan 1 test across 1 file.')).toBe(false);
});

test('registered named regression scene runs in both engines', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'fu-main-d1e-'));
  const packRoot = resolve(import.meta.dir, '../../worlds');
  const only = 'GOAL-FU-MAIN-D1E22840DEA72C98CF12-PROOF';
  try {
    const summary = await runSimWorlds({ worldId: 'supervisors', seed: 1, engine: 'both', only,
      expectBaseFile: null, runId: 'fu-main-d1e', stateRoot, packRoot,
      expectFile: join(packRoot, 'expect/supervisors', `${only}.json`), isolate: 'inline' });
    expect(summary.scenarios.map(({ scenario, engine, expected, actual, verdict }) => [scenario, engine, expected, actual, verdict])).toEqual([
      [only, 'legacy', 'green', 'pass', 'pass'],
      [only, 'graph', 'green', 'pass', 'pass'],
    ]);
    expect(summary.ok).toBe(true);
  } finally { rmSync(stateRoot, { recursive: true, force: true }); }
}, 120_000);
