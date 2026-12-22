import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorldPackInProcess, SIM_WORLD_PACK_ROOT } from '../kernel.js';

test('OP role-pack boot passes through SimKit on both engines', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'op-role-pack-proof-'));
  try {
    const { rows } = await runSimWorldPackInProcess({
      world: 'ops',
      packRoot: SIM_WORLD_PACK_ROOT,
      only: 'ELN-OP-ROLE-PACK-BOOT',
      seed: 1,
      engine: 'both',
      expectFile: join(SIM_WORLD_PACK_ROOT, 'expect/ops/eln-op-role-pack-boot.json'),
      expectBaseFile: null,
      runDir,
    });
    expect(rows.map(({ engine, actual, verdict, diffFirstLine }) => [engine, actual, verdict, diffFirstLine])).toEqual([
      ['legacy', 'pass', 'pass', null],
      ['graph', 'pass', 'pass', null],
    ]);
  } finally {
    rmSync(runDir, { recursive: true, force: true });
  }
});
