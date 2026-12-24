import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorldPackInProcess, SIM_WORLD_PACK_ROOT } from '../kernel.js';

const id = 'GOAL-FU-MAIN-C5F26938E58A17D865BB-PROOF';
test('the recovery proof runs in both engines', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'fu-c5-proof-'));
  try {
    const { rows } = await runSimWorldPackInProcess({ world: 'supervisors', only: id, engine: 'both', seed: 1, runDir, packRoot: SIM_WORLD_PACK_ROOT, expectFile: join(SIM_WORLD_PACK_ROOT, 'expect', 'supervisors', `${id}.json`), expectBaseFile: null });
    expect(rows.map(row => [row.engine, row.actual, row.verdict])).toEqual([['legacy', 'pass', 'pass'], ['graph', 'pass', 'pass']]);
  } finally { rmSync(runDir, { recursive: true, force: true }); }
}, 120_000);
