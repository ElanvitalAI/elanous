import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorldPackInProcess, SIM_WORLD_PACK_ROOT } from '../kernel.js';

test('ops OP-WRITE-NO-HQ-GUARD-SPLIT-BRAIN-2 passes through SimKit', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'ops-checklist-hq-guard-'));
  try {
    const output = await runSimWorldPackInProcess({
      world: 'ops',
      packRoot: SIM_WORLD_PACK_ROOT,
      only: 'OP-WRITE-NO-HQ-GUARD-SPLIT-BRAIN-2',
      seed: 1,
      engine: 'both',
      expectFile: join(SIM_WORLD_PACK_ROOT, 'expect/ops/op-write-no-hq-guard-split-brain-2.json'),
      expectBaseFile: null,
      runDir,
    });
    expect(output.rows.map(({ engine, actual, verdict }) => [engine, actual, verdict])).toEqual([
      ['legacy', 'pass', 'pass'],
      ['graph', 'pass', 'pass'],
    ]);
  } finally {
    rmSync(runDir, { recursive: true, force: true });
  }
});
