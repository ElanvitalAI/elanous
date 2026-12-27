import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorldPackInProcess, SIM_WORLD_PACK_ROOT } from '../kernel.js';

test('ended body temporary folders are cleaned in both engines for seeds 1..3', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'body-tmp-kept-'));
  try {
    for (const seed of [1, 2, 3]) {
      const result = await runSimWorldPackInProcess({
        world: 'ops', packRoot: SIM_WORLD_PACK_ROOT, only: 'PROMISE-KEPT-BODY-TMP-CLEANED', seed, engine: 'both',
        expectFile: join(SIM_WORLD_PACK_ROOT, 'expect/ops/promise-kept-body-tmp-cleaned.json'),
        expectBaseFile: null, runDir: join(runDir, String(seed)),
      });
      if (result.rows.some(row => row.actual !== 'pass')) console.error(JSON.stringify(result.rows, null, 2));
      expect(result.rows.map(({ engine, actual, verdict }) => [engine, actual, verdict])).toEqual([
        ['legacy', 'pass', 'pass'], ['graph', 'pass', 'pass'],
      ]);
    }
  } finally { rmSync(runDir, { recursive: true, force: true }); }
}, 180_000);
