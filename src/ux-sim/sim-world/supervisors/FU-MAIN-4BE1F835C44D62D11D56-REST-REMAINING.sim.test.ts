import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { sceneModule, simWorldScenes } from '../../../kit/requirement-judge/sim-evidence.js';
import { runSimWorlds } from '../kernel.js';

const id = 'FU-MAIN-4BE1F835C44D62D11D56-REST-REMAINING';
test('ratchetless receipt proof is registered and runs through both engines', async () => {
  expect(simWorldScenes('supervisors')?.has(id)).toBe(true);
  expect(sceneModule('supervisors', id)).toBe('src/ux-sim/sim-world/supervisors/FU-MAIN-4BE1F835C44D62D11D56-REST-REMAINING.ts');
  const stateRoot = mkdtempSync(join(tmpdir(), 'ratchetless-proof-'));
  try {
    const packRoot = resolve(import.meta.dir, '../../worlds');
    const summary = await runSimWorlds({ worldId: 'supervisors', seed: 101, engine: 'both', only: id, expectBaseFile: null,
      runId: id, stateRoot, packRoot, expectFile: join(packRoot, 'sim-world-expect.json'), isolate: 'inline' });
    expect(summary.scenarios.map(({ engine, expected, actual, verdict }) => [engine, expected, actual, verdict])).toEqual([
      ['legacy', 'green', 'pass', 'pass'], ['graph', 'green', 'pass', 'pass'],
    ]);
    expect(summary.ok).toBe(true);
  } finally { rmSync(stateRoot, { recursive: true, force: true }); }
}, 240_000);
