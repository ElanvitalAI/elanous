import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('a failed member result is retried before the swarm emits one decision card', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'browser-swarm-verify-'));
  try {
    const result = await runSimWorlds({
      worldId: 'browser', only: 'ELANOUS-BROWSER-SWARM-VERIFY', engine: 'graph', seed: 1,
      runId: 'browser-swarm-verify', stateRoot, expectBaseFile: null, isolate: 'inline',
    });
    expect(result.scenarios.map(row => [row.scenario, row.verdict, row.diffFirstLine])).toEqual([
      ['ELANOUS-BROWSER-SWARM-VERIFY', 'pass', null],
    ]);
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
});
