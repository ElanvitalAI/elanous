import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../src/ux-sim/sim-world/kernel.js';

test('essential catalog recovery scene is registered and green', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'essential-catalog-proof-'));
  try {
    const result = await runSimWorlds({
      worldId: 'supervisors', only: 'FU-MAIN-96576A7330ABD61EB72C-REST-REMAINING',
      stateRoot, runId: 'proof', seed: 1, engine: 'legacy', isolate: 'inline',
      expectFile: join(process.cwd(), 'src/ux-sim/worlds/expect/supervisors/FU-MAIN-96576A7330ABD61EB72C-REST-REMAINING.json'),
      expectBaseFile: null,
    });
    expect(result.scenarios).toHaveLength(1);
    expect(result.scenarios).toMatchObject([{ expected: 'green', actual: 'pass', verdict: 'pass' }]);
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
}, 180_000);
