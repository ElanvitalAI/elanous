import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { readSimWorldExpectTable } from '../expect-load.js';
import { loadSimWorldPack, runSimWorlds } from '../kernel.js';

const scene = 'GOAL-LAND-REPAIR-52012-PROOF';
const packRoot = resolve(import.meta.dir, '../../worlds');
const expectFile = join(packRoot, 'expect/supervisors/GOAL-LAND-REPAIR-52012-PROOF.json');

test('document and fresh-main repair and landing receipt proof run on both engines', async () => {
  expect(loadSimWorldPack('supervisors', packRoot).scenarios.filter(s => s.id === scene)).toEqual([
    { id: scene, module: 'src/ux-sim/sim-world/supervisors/GOAL-LAND-REPAIR-52012-PROOF.ts' },
  ]);
  expect(readSimWorldExpectTable(expectFile).entries[`supervisors/${scene}`]?.expect).toBe('green');
  const root = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), 'land-52012-'));
  try {
    const result = await runSimWorlds({ worldId: 'supervisors', only: scene, seed: 1, engine: 'both', stateRoot: root,
      packRoot, runId: 'land-52012', expectFile, expectBaseFile: null, isolate: 'sandbox' });
    expect(result.scenarios.map(({ engine, actual, verdict }) => ({ engine, actual, verdict }))).toEqual([
      { engine: 'legacy', actual: 'pass', verdict: 'pass' },
      { engine: 'graph', actual: 'pass', verdict: 'pass' },
    ]);
    expect(result.ok).toBe(true);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120000);
