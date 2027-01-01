import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../src/ux-sim/sim-world/kernel.js';

test('spot handover scene is registered and passes its pinned expectation', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'spot-handover-proof-'));
  try {
    const result = await runSimWorlds({
      worldId: 'supervisors', only: 'FU-MAIN-3E2CB9462CFF3C4AB0E4-REST-REMAINING',
      stateRoot, runId: 'proof', seed: 1, engine: 'legacy', isolate: 'inline',
      expectFile: join(process.cwd(), 'src/ux-sim/worlds/expect/supervisors/FU-MAIN-3E2CB9462CFF3C4AB0E4-REST-REMAINING.json'),
      expectBaseFile: null,
    });
    expect(result.scenarios).toHaveLength(1);
    expect(result.scenarios).toMatchObject([{ expected: 'green', actual: 'pass', verdict: 'pass' }]);
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
}, 180_000);
