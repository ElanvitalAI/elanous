import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../src/ux-sim/sim-world/kernel.js';

test('registered recovery proof runs the spawnElanous bypass ratchet and its mutation', async () => {
  const root = mkdtempSync(join(tmpdir(), 'fu-main-76a56810-proof-'));
  try {
    const result = await runSimWorlds({
      worldId: 'supervisors', only: 'GOAL-FU-MAIN-76A56810D4483EF52EC0-PROOF',
      stateRoot: root, runId: 'proof', seed: 1, engine: 'graph', isolate: 'inline', expectBaseFile: null,
    });
    expect(result.scenarios).toMatchObject([{ expected: 'green', actual: 'pass', verdict: 'pass' }]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 180_000);
