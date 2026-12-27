import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorldPackInProcess, SIM_WORLD_PACK_ROOT } from '../kernel.js';

test('HQ gate URL scene checks the wrapper and mail fallbacks in both engines', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'hq-gate-url-'));
  try {
    const result = await runSimWorldPackInProcess({
      world: 'ops', packRoot: SIM_WORLD_PACK_ROOT, only: 'PROMISE-KEPT-HQ-GATE-URL-ONE-SOURCE',
      seed: 1, engine: 'both', expectFile: join(SIM_WORLD_PACK_ROOT, 'expect/ops/promise-kept-hq-gate-url-one-source.json'),
      expectBaseFile: null, runDir,
    });
    expect(result.rows.map(({ engine, actual, verdict }) => [engine, actual, verdict])).toEqual([
      ['legacy', 'pass', 'pass'], ['graph', 'pass', 'pass'],
    ]);
  } finally { rmSync(runDir, { recursive: true, force: true }); }
}, 120_000);
