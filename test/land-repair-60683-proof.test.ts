import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../src/ux-sim/sim-world/kernel.js';

test('land repair 60683 runs the same-head refusal proof', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'land-60683-'));
  try {
    const result = await runSimWorlds({
      stateRoot,
      runId: 'proof',
      worldId: 'supervisors',
      only: 'GOAL-FU-MAIN-3BBD52A47275F7867F6F-PROOF',
      seed: 1,
      engine: 'graph',
      isolate: 'inline',
      expectBaseFile: null,
    });
    expect(result.scenarios).toEqual([expect.objectContaining({
      scenario: 'GOAL-FU-MAIN-3BBD52A47275F7867F6F-PROOF',
      verdict: 'pass',
    })]);
    expect(result.ok).toBe(true);
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
}, 30_000);
