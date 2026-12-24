import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { readSimWorldExpectTable } from '../expect-load.js';
import { loadSimWorldPack, runSimWorlds } from '../kernel.js';
import { simWorldScenarios } from './GOAL-FU-MAIN-6659903C46662B58F0CF-PROOF.js';
import type { SimWorldScenario } from '../types.js';

const scene = 'GOAL-FU-MAIN-6659903C46662B58F0CF-PROOF';
const packRoot = resolve(import.meta.dir, '../../worlds');
const expectFile = join(packRoot, 'expect/supervisors/goal-fu-main-6659903c46662b58f0cf-proof.json');

test('recovery proof can rerun in the same universe', async () => {
  const root = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), 'fu-main-repeat-'));
  try {
    const context = { universeRoot: root, recorder: { event() {} } } as unknown as Parameters<SimWorldScenario['run']>[0];
    expect((await simWorldScenarios[0]!.run(context)).ok).toBe(true);
    expect((await simWorldScenarios[0]!.run(context)).ok).toBe(true);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120_000);

test('recovery proof runs the named check and rejects the isolated mutation in both engines', async () => {
  expect(loadSimWorldPack('supervisors', packRoot).scenarios.filter(s => s.id === scene)).toEqual([
    { id: scene, module: 'src/ux-sim/sim-world/supervisors/GOAL-FU-MAIN-6659903C46662B58F0CF-PROOF.ts' },
  ]);
  expect(readSimWorldExpectTable(expectFile).entries[`supervisors/${scene}`]?.expect).toBe('green');
  const root = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), 'fu-main-6659903c-'));
  try {
    const result = await runSimWorlds({ worldId: 'supervisors', only: scene, seed: 1, engine: 'both', stateRoot: root,
      packRoot, runId: 'fu-main-6659903c', expectFile, expectBaseFile: null, isolate: 'inline' });
    if (!result.ok) console.error(JSON.stringify(result.scenarios));
    expect(result.scenarios.map(({ engine, actual, verdict }) => ({ engine, actual, verdict }))).toEqual([
      { engine: 'legacy', actual: 'pass', verdict: 'pass' },
      { engine: 'graph', actual: 'pass', verdict: 'pass' },
    ]);
    expect(result.ok).toBe(true);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120_000);
