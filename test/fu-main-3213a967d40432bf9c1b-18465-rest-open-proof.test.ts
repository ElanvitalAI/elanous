import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorldPackInProcess } from '../src/ux-sim/sim-world/kernel.js';

test('SSE recovery scene runs in both simulation engines', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'sse-recovery-proof-'));
  try {
    const root = join(import.meta.dir, '../src/ux-sim/worlds');
    const out = await runSimWorldPackInProcess({
      world: 'supervisors', packRoot: root, only: 'FU-MAIN-3213A967D40432BF9C1B-18465-REST-OPEN',
      seed: 1, engine: 'both', expectFile: join(root, 'expect/supervisors/FU-MAIN-3213A967D40432BF9C1B-18465-REST-OPEN.json'),
      expectBaseFile: null, runDir,
    });
    expect(out.rows.map(row => [row.engine, row.actual, row.verdict]), JSON.stringify(out.rows)).toEqual([
      ['legacy', 'pass', 'pass'], ['graph', 'pass', 'pass'],
    ]);
  } finally {
    rmSync(runDir, { recursive: true, force: true });
  }
// source: test/land-repair-64505-proof.test.ts
}, 240_000);
