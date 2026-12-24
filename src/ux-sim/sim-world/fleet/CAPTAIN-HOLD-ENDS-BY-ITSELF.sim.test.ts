import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './CAPTAIN-HOLD-ENDS-BY-ITSELF.js';

test('fleet/CAPTAIN-HOLD-ENDS-BY-ITSELF passes and is registered green', async () => {
  const root = resolve(import.meta.dir, '../../../..');
  expect(readFileSync(join(root, 'src/ux-sim/worlds/packs/fleet/CAPTAIN-HOLD-ENDS-BY-ITSELF.yaml'), 'utf8')).toContain('id: CAPTAIN-HOLD-ENDS-BY-ITSELF');
  const doc = JSON.parse(readFileSync(join(root, 'src/ux-sim/worlds/expect/fleet/CAPTAIN-HOLD-ENDS-BY-ITSELF.json'), 'utf8')) as { entries?: Record<string, { expect?: string }> };
  expect(doc.entries?.['fleet/CAPTAIN-HOLD-ENDS-BY-ITSELF']?.expect).toBe('green');
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-captain-hold-'));
  try {
    const ctx = {
      world: 'fleet', scenarioId: 'CAPTAIN-HOLD-ENDS-BY-ITSELF', seed: 1, engine: 'graph', universeRoot,
      recorder: { event: () => {} }, random: () => 0.5, device: () => { throw new Error('no device'); },
    } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 120_000);
