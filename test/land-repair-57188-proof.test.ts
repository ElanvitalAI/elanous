import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../src/ux-sim/sim-world/kernel.js';

test('land repair proof runs FACTS-VM-ACTOR-LOAD-SHADOW with a green receipt', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'land-57188-'));
  try {
    const result = await runSimWorlds({
      stateRoot,
      runId: 'proof',
      worldId: 'supervisors',
      only: 'FACTS-VM-ACTOR-LOAD-SHADOW',
      seed: 1,
      engine: 'graph',
      isolate: 'inline',
      expectBaseFile: null,
    });
    expect(result.scenarios).toEqual([expect.objectContaining({
      scenario: 'FACTS-VM-ACTOR-LOAD-SHADOW',
      expected: 'green',
      actual: 'pass',
      verdict: 'pass',
    })]);
    expect(result.ok).toBe(true);
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
}, 30_000);
