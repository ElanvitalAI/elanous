import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';

test('scene OPEN-PR-WITH-A-FAILING-BASELINE-GETS-A-NEXT-STEP passes on both engines', async () => {
  const only = 'OPEN-PR-WITH-A-FAILING-BASELINE-GETS-A-NEXT-STEP';
  const packRoot = resolve(import.meta.dir, '../../worlds');
  const runDir = mkdtempSync(join(tmpdir(), 'open-pr-baseline-pack-'));
  try {
    const result = await runSimWorldPackInProcess({
      world: 'supervisors',
      packRoot,
      only,
      seed: 1,
      engine: 'both',
      runDir,
      expectFile: join(packRoot, 'expect', 'supervisors', 'open-pr-with-a-failing-baseline-gets-a-next-step.json'),
      expectBaseFile: null,
    });
    expect(result.rows.map((row) => [row.engine, row.actual, row.verdict])).toEqual([
      ['legacy', 'pass', 'pass'],
      ['graph', 'pass', 'pass'],
    ]);
  } finally {
    rmSync(runDir, { recursive: true, force: true });
  }
}, 300_000);
