import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../src/ux-sim/sim-world/kernel.js';

test('land repair proof runs the idle probe timeout scene through the real sim runner', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'land-60208-'));
  try {
    const result = await runSimWorlds({
      stateRoot,
      runId: 'proof',
      worldId: 'supervisors',
      only: 'GOAL-IDLE-PROBE-8S-TIMEOUT-PROOF',
      seed: 1,
      engine: 'legacy',
      isolate: 'inline',
      expectBaseFile: null,
    });
    expect(result.scenarios).toEqual([expect.objectContaining({
      scenario: 'GOAL-IDLE-PROBE-8S-TIMEOUT-PROOF',
      expected: 'green',
      actual: 'pass',
      verdict: 'pass',
    })]);
    expect(result.ok).toBe(true);
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
}, 180_000);
