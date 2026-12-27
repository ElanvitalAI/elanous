import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorlds } from '../src/ux-sim/sim-world/kernel.js';

test('recovery proof runs the state-dir provenance ratchet and its mutation', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'fu-main-aee1-proof-'));
  const oldRepoRoot = process.env.FU_MAIN_AEE1F28866B91C72841A_REPO_ROOT;
  const oldSourceRoot = process.env.FU_MAIN_AEE1F28866B91C72841A_SOURCE_ROOT;
  try {
    process.env.FU_MAIN_AEE1F28866B91C72841A_REPO_ROOT = resolve(import.meta.dir, '..');
    process.env.FU_MAIN_AEE1F28866B91C72841A_SOURCE_ROOT = resolve(import.meta.dir, '..');
    const result = await runSimWorlds({
      worldId: 'supervisors', only: 'GOAL-FU-MAIN-AEE1F28866B91C72841A-PROOF',
      stateRoot, runId: 'proof', seed: 1, engine: 'legacy', isolate: 'inline',
      expectFile: join(process.cwd(), 'src/ux-sim/worlds/expect/supervisors/GOAL-FU-MAIN-AEE1F28866B91C72841A-PROOF.json'),
      expectBaseFile: null,
    });
    expect(result.scenarios).toMatchObject([{ expected: 'green', actual: 'pass', verdict: 'pass' }]);
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
    if (oldRepoRoot === undefined) delete process.env.FU_MAIN_AEE1F28866B91C72841A_REPO_ROOT;
    else process.env.FU_MAIN_AEE1F28866B91C72841A_REPO_ROOT = oldRepoRoot;
    if (oldSourceRoot === undefined) delete process.env.FU_MAIN_AEE1F28866B91C72841A_SOURCE_ROOT;
    else process.env.FU_MAIN_AEE1F28866B91C72841A_SOURCE_ROOT = oldSourceRoot;
  }
}, 180_000);
