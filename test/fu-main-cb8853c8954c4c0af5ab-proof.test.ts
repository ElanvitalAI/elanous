import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../src/ux-sim/sim-world/kernel.js';

test('receipt recovery proof runs the scene and original fixture', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'receipt-proof-test-'));
  try {
    const result = await runSimWorlds({ worldId: 'supervisors', only: 'GOAL-FU-MAIN-CB8853C8954C4C0AF5AB-PROOF', stateRoot, runId: 'proof', seed: 1, engine: 'legacy', isolate: 'inline', expectBaseFile: null });
    expect(result.scenarios).toMatchObject([{ expected: 'green', actual: 'pass', verdict: 'pass' }]);
  } finally { rmSync(stateRoot, { recursive: true, force: true }); }
}, 180_000);
