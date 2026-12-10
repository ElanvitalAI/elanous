import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadSimWorldPack, runSimWorldPackInProcess, SIM_WORLD_PACK_ROOT } from '../kernel.js';

test('HETERO-M1-VERB-ON-HAND-TAB-1 validates and runs all seven baselines before the injected edges', async () => {
  const world = 'verb-on-hand-tab';
  const ids = [
    'VERB-ON-HAND-TAB-L1-WATCH',
    'VERB-ON-HAND-TAB-L1-RESEARCH',
    'VERB-ON-HAND-TAB-L1-DECIDE',
    'VERB-ON-HAND-TAB-L1-MAKE',
    'VERB-ON-HAND-TAB-L1-EXECUTE',
    'VERB-ON-HAND-TAB-L1-VERIFY',
    'VERB-ON-HAND-TAB-L1-REMEMBER',
    'VERB-ON-HAND-TAB-L2-TAB-DEATH',
    'VERB-ON-HAND-TAB-L2-APPROVAL-WAIT',
    'VERB-ON-HAND-TAB-L2-FROZEN-SCREEN',
  ];
  expect(loadSimWorldPack(world, SIM_WORLD_PACK_ROOT).scenarios.map(row => row.id)).toEqual(ids);
  const runDir = mkdtempSync(join(tmpdir(), 'verb-on-hand-tab-'));
  try {
    const result = await runSimWorldPackInProcess({
      world, seed: 1, engine: 'graph', only: null, runDir, packRoot: SIM_WORLD_PACK_ROOT,
      expectFile: join(SIM_WORLD_PACK_ROOT, 'expect', `${world}.json`), expectBaseFile: null,
    });
    expect(result.rows.map(row => row.verdict), JSON.stringify(result.rows)).toEqual(ids.map(() => 'pass'));
  } finally {
    rmSync(runDir, { recursive: true, force: true });
  }
});
