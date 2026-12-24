import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './HANDOVER-ONE-SUBGRAPH.js';

test('fleet/HANDOVER-ONE-SUBGRAPH passes and is registered green', async () => {
  const root = resolve(import.meta.dir, '../../../..');
  expect(readFileSync(join(root, 'src/ux-sim/worlds/packs/fleet/HANDOVER-ONE-SUBGRAPH.yaml'), 'utf8')).toContain('id: HANDOVER-ONE-SUBGRAPH');
  const doc = JSON.parse(readFileSync(join(root, 'src/ux-sim/worlds/expect/fleet/HANDOVER-ONE-SUBGRAPH.json'), 'utf8')) as { entries?: Record<string, { expect?: string }> };
  expect(doc.entries?.['fleet/HANDOVER-ONE-SUBGRAPH']?.expect).toBe('green');
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-handover-one-'));
  try {
    const ctx = {
      world: 'fleet', scenarioId: 'HANDOVER-ONE-SUBGRAPH', seed: 1, engine: 'graph', universeRoot,
      recorder: { event: () => {} }, random: () => 0.5, device: () => { throw new Error('no device'); },
    } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 120_000);
