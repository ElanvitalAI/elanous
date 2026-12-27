import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../src/ux-sim/sim-world/kernel.js';

test('desktop preload modules retain isolated globals and working bridges', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'land-59425-'));
  try {
    const result = await runSimWorlds({ stateRoot, runId: 'proof', worldId: 'land', only: 'DESKTOP-TYPES-CLEAN-1226-REST-U1', seed: 1, engine: 'graph', isolate: 'inline', expectBaseFile: null });
    expect(result.scenarios).toEqual([expect.objectContaining({ scenario: 'DESKTOP-TYPES-CLEAN-1226-REST-U1', verdict: 'pass' })]);
    expect(result.ok).toBe(true);
  } finally { rmSync(stateRoot, { recursive: true, force: true }); }
}, 120_000);
