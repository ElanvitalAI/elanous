import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';

test('Skydive map and mutations run through the real supervisors pack entry', async () => {
  const only = 'GOAL-RTCU-SKYDIVE-UMBRELLA-0424-PROOF';
  const packRoot = resolve(import.meta.dir, '../../worlds');
  const runDir = mkdtempSync(join(tmpdir(), 'skydive-map-'));
  try {
    const result = await runSimWorldPackInProcess({
      world: 'supervisors', only, seed: 1, engine: 'both', packRoot, runDir,
      expectFile: join(packRoot, 'expect/supervisors', only + '.json'), expectBaseFile: null,
    });
    expect(result.rows.map(row => [row.engine, row.actual, row.verdict, row.diffFirstLine].filter(Boolean).join(':')).sort())
      .toEqual(['graph:pass:pass', 'legacy:pass:pass']);
  } finally { rmSync(runDir, { recursive: true, force: true }); }
});
