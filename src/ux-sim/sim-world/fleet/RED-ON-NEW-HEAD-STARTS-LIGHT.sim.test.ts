import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './RED-ON-NEW-HEAD-STARTS-LIGHT.js';

test('fleet/RED-ON-NEW-HEAD-STARTS-LIGHT passes and is registered green', async () => {
  const root = resolve(import.meta.dir, '../../../..');
  expect(readFileSync(join(root, 'src/ux-sim/worlds/packs/fleet/RED-ON-NEW-HEAD-STARTS-LIGHT.yaml'), 'utf8')).toContain('id: RED-ON-NEW-HEAD-STARTS-LIGHT');
  const doc = JSON.parse(readFileSync(join(root, 'src/ux-sim/worlds/expect/fleet/RED-ON-NEW-HEAD-STARTS-LIGHT.json'), 'utf8')) as { entries?: Record<string, { expect?: string }> };
  expect(doc.entries?.['fleet/RED-ON-NEW-HEAD-STARTS-LIGHT']?.expect).toBe('green');
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-new-head-'));
  try {
    const ctx = {
      world: 'fleet', scenarioId: 'RED-ON-NEW-HEAD-STARTS-LIGHT', seed: 1, engine: 'graph', universeRoot,
      recorder: { event: () => {} }, random: () => 0.5, device: () => { throw new Error('no device'); },
    } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 120_000);
