import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
import { runSimKit } from '../../simkit/run.js';
import { createSimWorldRecorder } from '../recorder.js';
import type { SimWorldEngine, SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './FLEET-OPENS-SCENE-PULL-REQUESTS-THAT-CAN-LAND.js';

const id = 'FLEET-OPENS-SCENE-PULL-REQUESTS-THAT-CAN-LAND';
test('pack and expectation are registered', () => {
  const pack = parse(readFileSync('src/ux-sim/worlds/packs/land/FLEET-OPENS-SCENE-PULL-REQUESTS-THAT-CAN-LAND.yaml', 'utf8'));
  expect(pack.scenarios).toEqual([{ id, module: 'src/ux-sim/sim-world/land/FLEET-OPENS-SCENE-PULL-REQUESTS-THAT-CAN-LAND.ts' }]);
  const table = JSON.parse(readFileSync('src/ux-sim/worlds/expect/land/FLEET-OPENS-SCENE-PULL-REQUESTS-THAT-CAN-LAND.json', 'utf8'));
  expect(table.entries[`land/${id}`]).toEqual({
    expect: 'green',
    reason: "The scene checks the opened body, landing's body reader, and one repair after a proof-only refusal.",
    greenSince: '2026-12-29',
  });
});
test('SimKit runs the registered scene on both engines', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'fleet-scene-simkit-'));
  try {
    const result = await runSimKit({ ref: `land/${id}`, seeds: [1], engine: 'both', isolate: 'inline', parent,
      isolationDeps: { lockParent: parent, portFree: async () => true }, publish: () => null, sourceHead: null });
    expect(result.receipt.runs.length).toBe(1);
    expect(result.receipt.runs[0]?.verdicts).toEqual({ legacy: 'pass', graph: 'pass' });
    expect(result.receipt.runs[0]?.firstDiff).toBeNull();
    expect(result.receipt.verdict).toBe('green');
    console.log(`SIMKIT_RESULT legacy=pass graph=pass verdict=${result.receipt.verdict}`);
  } finally { rmSync(parent, { recursive: true, force: true }); }
}, 120_000);
for (const engine of ['legacy', 'graph'] as const satisfies readonly SimWorldEngine[]) test(`scene proves the real path (${engine})`, async () => {
  const root = mkdtempSync(join(tmpdir(), 'fleet-scene-'));
  try {
    const ctx: SimWorldScenarioContext = { world: 'land', scenarioId: id, seed: 1, engine, universeRoot: root,
      recorder: createSimWorldRecorder({ dir: join(root, 'rec'), world: 'land', scenario: id, seed: 1, engine }),
      random: () => 0.5, device: () => { throw Error('unexpected device'); }, readProduct: () => { throw Error('unexpected product read'); } };
    const result = await simWorldScenarios[0]!.run(ctx);
    expect(result.ok).toBe(true);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120_000);
