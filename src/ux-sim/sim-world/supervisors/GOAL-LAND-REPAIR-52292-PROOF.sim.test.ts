import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';
import { exerciseLanding } from './GOAL-LAND-REPAIR-52292-PROOF.js';

test('landing requires a green receipt for the repaired head and refuses conflicts', async () => {
  expect(await exerciseLanding(1)).toEqual({ ok: true });
}, 300_000);

test('scene GOAL-LAND-REPAIR-52292-PROOF passes on both engines', async () => {
  const only = 'GOAL-LAND-REPAIR-52292-PROOF';
  const packRoot = resolve(import.meta.dir, '../../worlds');
  const runDir = mkdtempSync(join(tmpdir(), 'land-repair-52292-'));
  try {
    const result = await runSimWorldPackInProcess({ world: 'supervisors', packRoot, only, seed: 1, engine: 'both', runDir,
      expectFile: join(packRoot, 'expect', 'supervisors', only.toLowerCase() + '.json'), expectBaseFile: null });
    for (const row of result.rows) {
      if (row.actual !== 'pass') throw new Error(`${row.engine}: ${row.diffFirstLine ?? row.actual}`);
    }
    expect(result.rows.map(row => [row.engine, row.actual, row.verdict])).toEqual([['legacy', 'pass', 'pass'], ['graph', 'pass', 'pass']]);
  } finally { rmSync(runDir, { recursive: true, force: true }); }
}, 1_800_000); // Source: the repair task allows the push hook 30 minutes to finish.
