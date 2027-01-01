import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('the #61502 repair proof runs the real host path gate', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'land-repair-61502-'));
  try {
    const summary = await runSimWorlds({ worldId: 'supervisors', runId: 'land-repair-61502', only: 'GOAL-LAND-REPAIR-61502-PROOF', seed: 1, engine: 'graph', stateRoot, isolate: 'inline', expectBaseFile: null });
    expect(summary.scenarios.map(({ actual, verdict }) => ({ actual, verdict }))).toEqual([{ actual: 'pass', verdict: 'pass' }]);
    expect(summary.ok).toBe(true);
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
}, 60000);
