import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('the holder idle CPU scene passes through the ELS SimKit world', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'sim-world-holder-idle-'));
  try {
    const result = await runSimWorlds({
      worldId: 'els',
      seed: 1,
      engine: 'legacy',
      only: 'ELS-HOLDER-IDLE-CPU',
      expectBaseFile: null,
      isolate: 'inline',
      stateRoot,
      runId: 'holder-idle-cpu',
    });
    expect(result.scenarios.map(row => [row.scenario, row.verdict, row.diffFirstLine])).toEqual([
      ['ELS-HOLDER-IDLE-CPU', 'pass', null],
    ]);
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
});
