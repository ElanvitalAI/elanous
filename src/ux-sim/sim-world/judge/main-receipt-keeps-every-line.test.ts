import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';

test('C1 C2 E1 U1 use real git through both shipped judge scene engines', async () => {
  const runDir = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), 'sc-1527-scene-test-'));
  try {
    const root = resolve(import.meta.dir, '../../../..');
    const out = await runSimWorldPackInProcess({ world: 'judge', packRoot: join(root, 'src/ux-sim/worlds'),
      only: 'MAIN-RECEIPT-KEEPS-EVERY-LINE', seed: 1, engine: 'both', runDir,
      expectFile: join(root, 'src/ux-sim/worlds/expect/judge/main-receipt-keeps-every-line.json'), expectBaseFile: null });
    expect(out.rows.map(r => ({ engine: r.engine, actual: r.actual, verdict: r.verdict, diff: r.diffFirstLine }))).toEqual([
      { engine: 'legacy', actual: 'pass', verdict: 'pass', diff: null },
      { engine: 'graph', actual: 'pass', verdict: 'pass', diff: null },
    ]);
  } finally { rmSync(runDir, { recursive: true, force: true }); }
}, 120_000);
