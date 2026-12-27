import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { readSimWorldExpectTable } from '../expect-load.js';
import { loadSimWorldPack, runSimWorlds } from '../kernel.js';
import { LandWorld } from '../../land-graph-world.js';

const scene = 'LAND-REPAIR-54889-REST-REMAINING-REST-REMAINING';
const packRoot = resolve(import.meta.dir, '../../worlds');
const expectFile = join(packRoot, 'expect/supervisors/land-repair-54889-rest-remaining-rest-remaining.json');

test('remaining remaining scene preserves the recovery proof and tests landing decisions on both engines', async () => {
  expect(loadSimWorldPack('supervisors', packRoot).scenarios.filter(s => s.id === scene)).toEqual([
    { id: scene, module: 'src/ux-sim/sim-world/supervisors/LAND-REPAIR-54889-REST-REMAINING-REST-REMAINING.ts' },
  ]);
  expect(readSimWorldExpectTable(expectFile).entries[`supervisors/${scene}`]?.expect).toBe('green');
  const root = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), 'fu-main-readiness-proof-'));
  try {
    const result = await runSimWorlds({ worldId: 'supervisors', only: scene, seed: 1, engine: 'both', stateRoot: root,
      packRoot, runId: 'fu-main-readiness-proof', expectFile, expectBaseFile: null, isolate: 'inline' });
    expect(result.scenarios.map(({ engine, actual, verdict }) => ({ engine, actual, verdict }))).toEqual([
      { engine: 'legacy', actual: 'pass', verdict: 'pass' },
      { engine: 'graph', actual: 'pass', verdict: 'pass' },
    ]);
    expect(result.ok).toBe(true);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120000);

test('remaining remaining scene clears a prior land-world registry before replaying the proof', async () => {
  const leaked = new LandWorld(99);
  const root = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), 'fu-main-readiness-repeat-'));
  try {
    expect(LandWorld.all).toContain(leaked);
    const result = await runSimWorlds({ worldId: 'supervisors', only: scene, seed: 1, engine: 'both', stateRoot: root,
      packRoot, runId: 'fu-main-readiness-repeat', expectFile, expectBaseFile: null, isolate: 'inline' });
    expect(LandWorld.all).not.toContain(leaked);
    expect(result.scenarios.map(({ engine, actual, verdict }) => ({ engine, actual, verdict }))).toEqual([
      { engine: 'legacy', actual: 'pass', verdict: 'pass' },
      { engine: 'graph', actual: 'pass', verdict: 'pass' },
    ]);
    expect(result.ok).toBe(true);
  } finally { leaked.dispose(); rmSync(root, { recursive: true, force: true }); }
}, 120000);
