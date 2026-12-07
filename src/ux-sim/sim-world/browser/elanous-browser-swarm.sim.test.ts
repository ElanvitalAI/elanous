import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('browser swarm recovers one member and verifies synthetic quotes before emitting its card', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'browser-swarm-world-'));
  try {
    const result = await runSimWorlds({
      worldId: 'browser', only: 'ELANOUS-BROWSER-SWARM', engine: 'graph', seed: 1,
      runId: 'browser-swarm', stateRoot, expectBaseFile: null, isolate: 'inline',
    });
    expect(result.scenarios.map(row => [row.scenario, row.verdict, row.diffFirstLine])).toEqual([
      ['ELANOUS-BROWSER-SWARM', 'pass', null],
    ]);
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
});
