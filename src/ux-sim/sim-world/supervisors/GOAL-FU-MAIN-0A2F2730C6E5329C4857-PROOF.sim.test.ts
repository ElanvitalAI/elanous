import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GOAL-FU-MAIN-0A2F2730C6E5329C4857-PROOF.js';
import { simWorldScenarios as kingdom } from './jud-kingdom-loop.js';
import { runSimKit } from '../../simkit/run.js';

test('security recovery proof runs and is registered with its expectation', async () => {
  const root = resolve(import.meta.dir, '../../../..');
  const id = 'GOAL-FU-MAIN-0A2F2730C6E5329C4857-PROOF';
  expect(readFileSync(join(root, 'src/ux-sim/worlds/packs/supervisors/FU-MAIN-0A2F2730C6E5329C4857.yaml'), 'utf8')).toContain(`id: ${id}`);
  const doc = JSON.parse(readFileSync(join(root, 'src/ux-sim/worlds/expect/supervisors/FU-MAIN-0A2F2730C6E5329C4857.json'), 'utf8'));
  expect(doc.entries[`supervisors/${id}`].expect).toBe('green');
  const universeRoot = mkdtempSync(join(tmpdir(), 'fu-main-proof-'));
  try {
    const ctx = { world: 'supervisors', scenarioId: id, seed: 1, engine: 'graph', universeRoot, recorder: { event: () => {}, step: () => {} }, random: () => 0.5, device: () => { throw new Error('no device'); } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 120_000);

test('missing security scene is a diagnosed failure', async () => {
  const scenes = kingdom as Array<(typeof kingdom)[number]>;
  const index = scenes.findIndex(scene => scene.id === 'JK-SEC-LOOP');
  expect(index).toBeGreaterThanOrEqual(0);
  const [security] = scenes.splice(index, 1);
  try {
    const result = await simWorldScenarios[0]!.run({} as SimWorldScenarioContext);
    expect(result).toEqual({ ok: false, reason: 'security scene missing', diff: 'JK-SEC-LOOP not found' });
  } finally {
    if (security) scenes.splice(index, 0, security);
  }
});

test('proof is discoverable through SimKit', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'fu-main-registered-'));
  try {
    const result = await runSimKit({ ref: 'supervisors/GOAL-FU-MAIN-0A2F2730C6E5329C4857-PROOF', seeds: [1], engine: 'graph', isolate: 'inline', parent, isolationDeps: { lockParent: parent, portFree: async () => true }, publish: () => null, sourceHead: null });
    expect(result.receipt.why).toEqual([]);
    expect(result.receipt.verdict).toBe('green');
    expect(result.receipt.scenes).toEqual(['GOAL-FU-MAIN-0A2F2730C6E5329C4857-PROOF']);
    expect(result.receipt.totals).toMatchObject({ runs: 1, pass: 1, failures: 0 });
  } finally { rmSync(parent, { recursive: true, force: true }); }
}, 120_000);
