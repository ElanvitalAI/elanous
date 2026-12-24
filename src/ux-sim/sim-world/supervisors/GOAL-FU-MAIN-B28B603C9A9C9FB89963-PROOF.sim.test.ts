import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { sceneModule, simWorldScenes } from '../../../kit/requirement-judge/sim-evidence.js';
import { runSimWorlds } from '../kernel.js';

const id = 'GOAL-FU-MAIN-B28B603C9A9C9FB89963-PROOF';
test('recovery proof is registered and runs through both engines', async () => {
  expect(simWorldScenes('supervisors')?.has(id)).toBe(true);
  expect(sceneModule('supervisors', id)).toBe('src/ux-sim/sim-world/supervisors/GOAL-FU-MAIN-B28B603C9A9C9FB89963-PROOF.ts');
  const stateRoot = mkdtempSync(join(tmpdir(), 'recovery-proof-'));
  try {
    const packRoot = resolve(import.meta.dir, '../../worlds');
    const summary = await runSimWorlds({ worldId: 'supervisors', seed: 1, engine: 'both', only: id, expectBaseFile: null,
      runId: id, stateRoot, packRoot, expectFile: join(packRoot, 'sim-world-expect.json'), isolate: 'inline' });
    expect(summary.scenarios.map(({ engine, expected, actual, verdict }) => [engine, expected, actual, verdict])).toEqual([
      ['legacy', 'green', 'pass', 'pass'], ['graph', 'green', 'pass', 'pass'],
    ]);
    expect(summary.ok).toBe(true);
  } finally { rmSync(stateRoot, { recursive: true, force: true }); }
}, 240_000);
