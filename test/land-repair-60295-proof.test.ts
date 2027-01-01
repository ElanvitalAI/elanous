import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../src/ux-sim/sim-world/kernel.js';

test('land repair 60295 keeps the company gate green without PostgreSQL', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'land-60295-'));
  try {
    const result = await runSimWorlds({ stateRoot, runId: 'proof', worldId: 'land', only: 'GOAL-POST-LAND-CORE-60153-PROOF', seed: 1, engine: 'graph', isolate: 'inline', expectBaseFile: null });
    expect(result.scenarios).toEqual([expect.objectContaining({ scenario: 'GOAL-POST-LAND-CORE-60153-PROOF', verdict: 'pass' })]);
    expect(result.ok).toBe(true);
  } finally { rmSync(stateRoot, { recursive: true, force: true }); }
}, 120_000);
