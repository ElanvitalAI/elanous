import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './SIX-WAYS-A-WEAVE-CAN-CALL-THEM.js';
import { loadSimWorldPack, runSimWorlds, SIM_WORLD_PACK_ROOT } from '../kernel.js';

test('graph/SIX-WAYS-A-WEAVE-CAN-CALL-THEM passes and is registered green', async () => {
  const root = resolve(import.meta.dir, '../../../..');
  expect(readFileSync(join(root, 'src/ux-sim/worlds/packs/graph/SIX-WAYS-A-WEAVE-CAN-CALL-THEM.yaml'), 'utf8')).toContain('id: SIX-WAYS-A-WEAVE-CAN-CALL-THEM');
  const doc = JSON.parse(readFileSync(join(root, 'src/ux-sim/worlds/expect/graph/SIX-WAYS-A-WEAVE-CAN-CALL-THEM.json'), 'utf8')) as { entries?: Record<string, { expect?: string }> };
  expect(doc.entries?.['graph/SIX-WAYS-A-WEAVE-CAN-CALL-THEM']?.expect).toBe('green');
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-plain-values-'));
  try {
    const ctx = {
      world: 'graph', scenarioId: 'SIX-WAYS-A-WEAVE-CAN-CALL-THEM', seed: 1, engine: 'graph', universeRoot,
      recorder: { event: () => {} }, random: () => 0.5, device: () => { throw new Error('no device'); },
    } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 120_000);

test('the Union repair runs through the supervisor world kernel', async () => {
  const id = 'GOAL-LAND-REPAIR-64289-PROOF';
  expect(loadSimWorldPack('supervisors', SIM_WORLD_PACK_ROOT).scenarios.some(row => row.id === id)).toBe(true);
  const root = mkdtempSync(join(tmpdir(), 'land-64289-proof-'));
  try {
    const result = await runSimWorlds({ worldId: 'supervisors', only: id, engine: 'legacy', seed: 1,
      stateRoot: root, runId: 'repair-proof', expectBaseFile: null, isolate: 'inline' });
    expect(result.ok).toBe(true);
    expect(result.scenarios).toHaveLength(1);
    expect(result.scenarios[0]).toMatchObject({ scenario: id, actual: 'pass', verdict: 'pass' });
  } finally { rmSync(root, { recursive: true, force: true }); }
// source: #64289
}, 180_000);

test('the merged Union parts and goal binding run through the supervisor world kernel', async () => {
  const id = 'GOAL-LAND-REPAIR-66339-PROOF';
  expect(loadSimWorldPack('supervisors', SIM_WORLD_PACK_ROOT).scenarios.some(row => row.id === id)).toBe(true);
  const root = mkdtempSync(join(tmpdir(), 'land-66339-proof-'));
  try {
    const result = await runSimWorlds({ worldId: 'supervisors', only: id, engine: 'legacy', seed: 1, stateRoot: root, runId: 'repair-proof', expectBaseFile: null, isolate: 'inline' });
    expect(result.ok).toBe(true);
    expect(result.scenarios[0]).toMatchObject({ scenario: id, actual: 'pass', verdict: 'pass' });
  } finally { rmSync(root, { recursive: true, force: true }); }
// source: #66339
}, 180_000);
