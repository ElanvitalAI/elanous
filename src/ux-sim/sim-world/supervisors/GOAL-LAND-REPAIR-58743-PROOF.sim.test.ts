import { expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';

test('PR 58743 assertions remain intact and the repair scene runs on both engines', async () => {
  const original = execFileSync('git', ['show', '8bbb013c438e:src/kit/ops-values/money-signature-line.test.ts'], { encoding: 'utf8' });
  const current = readFileSync('src/kit/ops-values/money-signature-line.test.ts', 'utf8');
  expect(current.replace('setOpsValue, syncSnapshot, unsetOpsValue', 'setOpsValue, unsetOpsValue')
    .replace('    syncSnapshot({ stateRoot });\n', '')).toBe(original);
  const runDir = mkdtempSync(join(tmpdir(), 'land-repair-58743-'));
  const packRoot = resolve(import.meta.dir, '../../worlds');
  try {
    const result = await runSimWorldPackInProcess({ world: 'supervisors', packRoot,
      only: 'GOAL-LAND-REPAIR-58743-PROOF', seed: 1, engine: 'both',
      expectFile: join(packRoot, 'expect/supervisors/GOAL-LAND-REPAIR-58743-PROOF.json'), expectBaseFile: null, runDir });
    if (result.rows.some(row => row.actual !== 'pass')) throw new Error(JSON.stringify(result.rows));
    expect(result.rows.map(row => [row.engine, row.actual, row.verdict])).toEqual([
      ['legacy', 'pass', 'pass'], ['graph', 'pass', 'pass'],
    ]);
  } finally { rmSync(runDir, { recursive: true, force: true }); }
});
