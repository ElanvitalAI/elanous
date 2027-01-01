import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../src/ux-sim/sim-world/kernel.js';

test('pre-aborted prompt proof scene is registered and green', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'abort-proof-'));
  try {
    const result = await runSimWorlds({
      worldId: 'supervisors', only: 'FU-MAIN-6192088189CCDFF100BC-REST-REMAINING',
      stateRoot, runId: 'proof', seed: 1, engine: 'legacy', isolate: 'inline',
      expectFile: join(process.cwd(), 'src/ux-sim/worlds/expect/supervisors/FU-MAIN-6192088189CCDFF100BC-REST-REMAINING.json'),
      expectBaseFile: null,
    });
    expect(result.scenarios).toHaveLength(1);
    expect(result.scenarios[0]).toMatchObject({ expected: 'green', actual: 'pass', verdict: 'pass' });
    expect(result.ok).toBe(true);
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
}, 180_000);
