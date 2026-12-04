import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';
import { inspectionFieldsMatch, secretNetworkFieldsMatch } from './hand-plugin-scout.js';

test('inspection fields coexist with required secret and network columns', () => {
  const expected = { license: 'pass', permissions: 'fail', maintenance: 'pass', security: 'fail' };
  const actual: Record<string, unknown> = { ...expected, secretAccess: 'fail', network: 'fail', extra: 'allowed' };
  expect(inspectionFieldsMatch(actual, expected)).toBe(true);
  expect(secretNetworkFieldsMatch(actual)).toBe(true);
  for (const key of ['license', 'permissions', 'maintenance', 'security', 'secretAccess', 'network']) {
    const missing = { ...actual };
    delete missing[key];
    const wrong = { ...actual, [key]: 'incorrect' };
    const check = key === 'secretAccess' || key === 'network' ? secretNetworkFieldsMatch : (value: Record<string, unknown>) => inspectionFieldsMatch(value, expected);
    expect(check(missing)).toBe(false);
    expect(check(wrong)).toBe(false);
  }
});

const root = resolve(import.meta.dir, '../../../..');

test('scouting scene records the missing cycle command on both engines', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'scout-scene-'));
  try {
    const result = await runSimWorldPackInProcess({
      world: 'hands', packRoot: join(root, 'src/ux-sim/worlds'), only: 'HAND-PLUGIN-SCOUT', seed: 1,
      engine: 'both', expectFile: join(root, 'src/ux-sim/worlds/expect/hands/hand-plugin-scout.json'),
      expectBaseFile: null, runDir,
    });
    expect(result.rows.map((row) => `${row.engine}:${row.actual}:${row.verdict}`)).toEqual(['legacy:fail:xfail', 'graph:fail:xfail']);
  } finally { rmSync(runDir, { recursive: true, force: true }); }
});
