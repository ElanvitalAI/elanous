import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../src/ux-sim/sim-world/kernel.js';

test('desktop weave proof scene is registered and green', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'desktop-weave-proof-'));
  try {
    const result = await runSimWorlds({
      worldId: 'supervisors', only: 'FU-MAIN-C519527F6B48D15B7FFF-REST-REMAINING',
      stateRoot, runId: 'proof', seed: 1, engine: 'legacy', isolate: 'inline',
      expectFile: join(process.cwd(), 'src/ux-sim/worlds/expect/supervisors/FU-MAIN-C519527F6B48D15B7FFF-REST-REMAINING.json'),
      expectBaseFile: null,
    });
    expect(result.scenarios).toMatchObject([{ expected: 'green', actual: 'pass', verdict: 'pass' }]);
    expect(result.scenarios).toHaveLength(1);
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
}, 180_000);
