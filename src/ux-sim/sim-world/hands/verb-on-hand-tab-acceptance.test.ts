import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('hand-tab acceptance scene passes on both SimKit engines', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'hand-tab-acceptance-'));
  try {
    const result = await runSimWorlds({
      worldId: 'hands', only: 'HETERO-M1-VERB-ON-HAND-TAB-6', engine: 'both', seed: 1,
      stateRoot, runId: 'hand-tab-acceptance-test', expectBaseFile: null, isolate: 'inline',
    });
    expect(result.scenarios.map(row => [row.engine, row.verdict]).sort()).toEqual([
      ['graph', 'pass'], ['legacy', 'pass'],
    ]);
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
}, 60_000);
