import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { sceneModule, simWorldScenes } from '../../../kit/requirement-judge/sim-evidence.js';
import { runSimWorlds } from '../kernel.js';

const id = 'GOAL-FU-MAIN-757E844B0D569B943887-PROOF';
test('registered recovery proof reproduces the named failure without the repair', async () => {
  expect(simWorldScenes('supervisors')?.has(id)).toBe(true);
  expect(sceneModule('supervisors', id)).toBe('src/ux-sim/sim-world/supervisors/GOAL-FU-MAIN-757E844B0D569B943887-PROOF.ts');
  const stateRoot = mkdtempSync(join(tmpdir(), 'fu-757e-proof-'));
  try {
    const packRoot = resolve(import.meta.dir, '../../worlds');
    const result = await runSimWorlds({ worldId: 'supervisors', seed: 1, engine: 'legacy', only: id,
      expectBaseFile: null, runId: id, stateRoot, packRoot,
      expectFile: join(packRoot, 'sim-world-expect.json'), isolate: 'inline' });
    expect(result.scenarios.map(({ scenario, expected, actual, verdict }) => [scenario, expected, actual, verdict]))
      .toEqual([[id, 'green', 'pass', 'pass']]);
    expect(result.ok).toBe(true);
  } finally { rmSync(stateRoot, { recursive: true, force: true }); }
}, 150_000);
