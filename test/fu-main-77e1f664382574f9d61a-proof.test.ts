import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../src/ux-sim/sim-world/kernel.js';

test('recovery proof runs the malformed request evidence scenario', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'dr-recovery-proof-'));
  try {
    const result = await runSimWorlds({ worldId: 'supervisors', only: 'GOAL-FU-MAIN-77E1F664382574F9D61A-PROOF',
      stateRoot, runId: 'proof', seed: 1, engine: 'graph', isolate: 'inline', expectBaseFile: null });
    expect(result.scenarios).toMatchObject([{ expected: 'green', actual: 'pass', verdict: 'pass' }]);
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
}, 120_000);
