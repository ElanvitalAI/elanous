import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { loadSimWorldPack, runSimWorlds } from '../kernel.js';

const worldId = 'supervisors';
const only = 'GOAL-FU-MAIN-5F165F691E3F737705EF-PROOF';
const packRoot = resolve(import.meta.dir, '../../worlds');
const expectFile = join(packRoot, 'expect/supervisors/goal-fu-main-5f165f691e3f737705ef-proof.json');

test('recovery scene is registered and passes both engines', async () => {
  expect(loadSimWorldPack(worldId, packRoot).scenarios.filter(row => row.id === only)).toEqual([{
    id: only, module: 'src/ux-sim/sim-world/supervisors/goal-fu-main-5f165f691e3f737705ef-proof.ts',
  }]);
  const root = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), 'host-exec-recovery-'));
  try {
    const result = await runSimWorlds({ worldId, only, seed: 1, engine: 'both', stateRoot: root, packRoot,
      runId: 'host-exec-recovery', expectFile, expectBaseFile: null, isolate: 'inline' });
    if (!result.ok) console.error(JSON.stringify(result.scenarios, null, 2));
    expect(result.scenarios.map(({ engine, expected, actual, verdict, diffFirstLine }) =>
      ({ engine, expected, actual, verdict, diffFirstLine }))).toEqual([
      { engine: 'legacy', expected: 'green', actual: 'pass', verdict: 'pass', diffFirstLine: null },
      { engine: 'graph', expected: 'green', actual: 'pass', verdict: 'pass', diffFirstLine: null },
    ]);
    expect(result.ok).toBe(true);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120000);
