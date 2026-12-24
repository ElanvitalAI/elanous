import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { sceneModule, simWorldScenes } from '../../../kit/requirement-judge/sim-evidence.js';
import { runSimWorlds } from '../kernel.js';

const id = 'GOAL-FU-MAIN-1D386BBE47257F72B379-PROOF';

test('recovery proof is registered and exercises the test and conductor paths', async () => {
  expect(simWorldScenes('supervisors')?.has(id)).toBe(true);
  expect(sceneModule('supervisors', id)).toBe('src/ux-sim/sim-world/supervisors/GOAL-FU-MAIN-1D386BBE47257F72B379-PROOF.ts');
  const stateRoot = mkdtempSync(join(tmpdir(), 'fu-main-1d386-proof-'));
  try {
    const packRoot = resolve(import.meta.dir, '../../worlds');
    const summary = await runSimWorlds({ worldId: 'supervisors', seed: 1, engine: 'legacy', only: id,
      expectBaseFile: null, runId: `${id}-test`, stateRoot, packRoot,
      expectFile: join(packRoot, 'sim-world-expect.json'), isolate: 'inline' });
    expect(summary.scenarios.map(({ scenario, expected, actual, verdict }) => [scenario, expected, actual, verdict]))
      .toEqual([[id, 'green', 'pass', 'pass']]);
    expect(summary.ok).toBe(true);
  } finally { rmSync(stateRoot, { recursive: true, force: true }); }
}, 150_000);
