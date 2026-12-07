import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('registered VM pressure scene proves the live refusal and the simulated lifecycle', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'vm-pressure-world-'));
  try {
    const summary = await runSimWorlds({
      worldId: 'machine-infra',
      only: 'VM-PRESSURE-AUTOSTART',
      seed: 1,
      engine: 'both',
      expectBaseFile: null,
      runId: 'vm-pressure-test',
      stateRoot,
      isolate: 'inline',
    });
    expect(summary.scenarios.map(scenario => scenario.verdict)).toEqual(['pass', 'pass']);
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
});
