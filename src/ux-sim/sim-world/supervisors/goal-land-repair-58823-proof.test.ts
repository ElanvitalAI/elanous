import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { readSimWorldExpectTable } from '../expect-load.js';
import { loadSimWorldPack, runSimWorlds } from '../kernel.js';

const scene = 'GOAL-LAND-REPAIR-58823-PROOF';
const packRoot = resolve(import.meta.dir, '../../worlds');
const expectFile = join(packRoot, `expect/supervisors/${scene.toLowerCase()}.json`);

test('the recorded no-test failure is rejected and the real failure remains repairable', async () => {
  expect(loadSimWorldPack('supervisors', packRoot).scenarios.filter(s => s.id === scene)).toEqual([
    { id: scene, module: 'src/ux-sim/sim-world/supervisors/goal-land-repair-58823-proof.ts' },
  ]);
  expect(readSimWorldExpectTable(expectFile).entries[`supervisors/${scene}`]?.expect).toBe('green');
  const root = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), 'land-repair-58823-proof-'));
  try {
    const result = await runSimWorlds({
      worldId: 'supervisors', only: scene, seed: 1, engine: 'both', stateRoot: root,
      packRoot, runId: 'land-repair-58823-proof', expectFile, expectBaseFile: null, isolate: 'sandbox',
    });
    expect(result.scenarios.map(({ engine, actual, verdict }) => ({ engine, actual, verdict }))).toEqual([
      { engine: 'legacy', actual: 'pass', verdict: 'pass' },
      { engine: 'graph', actual: 'pass', verdict: 'pass' },
    ]);
    expect(result.ok).toBe(true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 300_000);
