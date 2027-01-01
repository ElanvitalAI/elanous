import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../src/ux-sim/sim-world/kernel.js';

test('provider summary recovery scene is registered and runs', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'provider-summary-scene-'));
  try {
    const result = await runSimWorlds({
      worldId: 'supervisors', only: 'FU-MAIN-A325E785E85C7DC3832F-REST-REMAINING',
      stateRoot, runId: 'proof', seed: 1, engine: 'both', isolate: 'inline',
      expectFile: join(process.cwd(), 'src/ux-sim/worlds/expect/supervisors/FU-MAIN-A325E785E85C7DC3832F-REST-REMAINING.json'),
      expectBaseFile: null,
    });
    expect(result.scenarios).toHaveLength(2);
    expect(result.scenarios).toMatchObject([
      { engine: 'legacy', expected: 'green', actual: 'pass', verdict: 'pass' },
      { engine: 'graph', expected: 'green', actual: 'pass', verdict: 'pass' },
    ]);
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
}, 180_000);
