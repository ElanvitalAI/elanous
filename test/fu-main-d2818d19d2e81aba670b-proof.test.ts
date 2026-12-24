import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../src/ux-sim/sim-world/kernel.js';

test('registered recovery proof exercises the test and conductor paths', async () => {
  const root = mkdtempSync(join(tmpdir(), 'loop-contract-sim-'));
  try {
    const result = await runSimWorlds({ worldId: 'supervisors', only: 'GOAL-FU-MAIN-D2818D19D2E81ABA670B-PROOF',
      stateRoot: root, runId: 'proof', seed: 1, engine: 'graph', isolate: 'inline', expectBaseFile: null });
    expect(result.scenarios).toMatchObject([{ expected: 'green', actual: 'pass', verdict: 'pass' }]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 120_000);
