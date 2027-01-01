import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('the launch proof passes through the registered supervisors scene', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'land-65523-'));
  try {
    const result = await runSimWorlds({ stateRoot, runId: 'land-65523', worldId: 'supervisors', only: 'GOAL-LAND-REPAIR-65523-PROOF', seed: 1, engine: 'legacy', isolate: 'inline', expectBaseFile: null });
    expect(result.scenarios.map(({ scenario, expected, actual, verdict }) => [scenario, expected, actual, verdict])).toEqual([
      ['GOAL-LAND-REPAIR-65523-PROOF', 'green', 'pass', 'pass'],
    ]);
    expect(result.ok).toBe(true);
  } finally { rmSync(stateRoot, { recursive: true, force: true }); }
// source: #65523 — the proof launches a body process and installs the real hook.
}, 120_000);
