import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('the original seat receives one long-shell completion through live and replay wiring', async () => {
  const cell = 'SHELL-WORKER-SESSION-3';
  const root = mkdtempSync(join(tmpdir(), 'shell-worker-session-3-'));
  try {
    const result = await runSimWorlds({
      worldId: 'supervisors', seed: 1, engine: 'both', only: cell,
      stateRoot: root, runId: cell, expectBaseFile: null, isolate: 'inline',
    });
    expect(result.scenarios.map(({ scenario, engine, verdict }) => [scenario, engine, verdict])).toEqual([
      [cell, 'legacy', 'pass'],
      [cell, 'graph', 'pass'],
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
