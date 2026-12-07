import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('EXT-CLI-HAND-NO-WAKE passes on both SimKit engines', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'ext-cli-hand-wake-'));
  try {
    const result = await runSimWorlds({
      worldId: 'hands', only: 'EXT-CLI-HAND-NO-WAKE', engine: 'both', seed: 1,
      stateRoot, runId: 'ext-cli-hand-no-wake-test', expectBaseFile: null, isolate: 'inline',
    });
    expect(result.scenarios.map(row => [row.engine, row.actual, row.verdict, row.diffFirstLine]).sort()).toEqual([
      ['graph', 'pass', 'pass', null], ['legacy', 'pass', 'pass', null],
    ]);
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
}, 60_000);
