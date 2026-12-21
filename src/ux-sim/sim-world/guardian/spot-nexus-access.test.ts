import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';

test('guardian/GOAL-SPOT-NEXUS-HQ-PORT-TAG-PATH-ALLOW-PROOF', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'spot-nexus-'));
  const packRoot = join(import.meta.dir, '../../worlds');
  try {
    const { rows } = await runSimWorldPackInProcess({
      world: 'guardian', packRoot, only: 'GOAL-SPOT-NEXUS-HQ-PORT-TAG-PATH-ALLOW-PROOF',
      seed: 1, engine: 'both', runDir, expectFile: join(packRoot, 'expect/guardian.json'), expectBaseFile: null,
    });
    expect(rows.map(r => [r.engine, r.actual, r.verdict])).toEqual([
      ['legacy', 'pass', 'pass'], ['graph', 'pass', 'pass'],
    ]);
  } finally { rmSync(runDir, { recursive: true, force: true }); }
});
