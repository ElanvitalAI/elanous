import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';

const root = resolve(import.meta.dir, '../../worlds');
const id = 'GOAL-LAND-REPAIR-61100-PROOF';
test('main and PR harvest contracts and refusal paths run together', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'land-repair-61100-'));
  try {
    const result = await runSimWorldPackInProcess({ world: 'supervisors', packRoot: root, only: id, seed: 1,
      engine: 'legacy', expectFile: join(root, 'expect/supervisors', `${id}.json`), expectBaseFile: null, runDir });
    expect(result.rows.map(row => ({ actual: row.actual, diff: row.diffFirstLine ?? null }))).toEqual([{ actual: 'pass', diff: null }]);
  } finally { rmSync(runDir, { recursive: true, force: true }); }
}, 120_000);
