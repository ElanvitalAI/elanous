import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorldPackInProcess, SIM_WORLD_PACK_ROOT } from '../kernel.js';

test('chaos LAND-REPAIR-51700-REST-REMAINING runs the signal-to-organ path on both engines', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'chaos-land-repair-51700-'));
  try {
    const output = await runSimWorldPackInProcess({ world: 'chaos', packRoot: SIM_WORLD_PACK_ROOT, only: 'LAND-REPAIR-51700-REST-REMAINING', seed: 1, engine: 'both', expectFile: join(SIM_WORLD_PACK_ROOT, 'expect/chaos/land-repair-51700-remaining.json'), expectBaseFile: null, runDir });
    expect(output.rows.map(({ engine, actual, verdict }) => [engine, actual, verdict])).toEqual([['legacy', 'pass', 'pass'], ['graph', 'pass', 'pass']]);
  } finally { rmSync(runDir, { recursive: true, force: true }); }
});
