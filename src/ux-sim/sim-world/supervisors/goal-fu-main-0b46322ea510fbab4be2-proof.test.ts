import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { readSimWorldExpectTable } from '../expect-load.js';
import { loadSimWorldPack, runSimWorlds } from '../kernel.js';

const scene = 'GOAL-FU-MAIN-0B46322EA510FBAB4BE2-PROOF';
const packRoot = resolve(import.meta.dir, '../../worlds');
const expectFile = join(packRoot, 'expect/supervisors/goal-fu-main-0b46322ea510fbab4be2-proof.json');

test('IME recovery proof is registered and runs on both engines', async () => {
  expect(loadSimWorldPack('supervisors', packRoot).scenarios.filter(s => s.id === scene)).toEqual([
    { id: scene, module: 'src/ux-sim/sim-world/supervisors/goal-fu-main-0b46322ea510fbab4be2-proof.ts' },
  ]);
  expect(readSimWorldExpectTable(expectFile).entries[`supervisors/${scene}`]?.expect).toBe('green');
  const root = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), 'fu-main-ime-proof-'));
  try {
    const result = await runSimWorlds({ worldId: 'supervisors', only: scene, seed: 1, engine: 'both', stateRoot: root,
      packRoot, runId: 'fu-main-ime-proof', expectFile, expectBaseFile: null, isolate: 'inline' });
    expect(result.scenarios.map(({ engine, actual, verdict }) => ({ engine, actual, verdict }))).toEqual([
      { engine: 'legacy', actual: 'pass', verdict: 'pass' },
      { engine: 'graph', actual: 'pass', verdict: 'pass' },
    ]);
    expect(result.ok).toBe(true);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120000);
