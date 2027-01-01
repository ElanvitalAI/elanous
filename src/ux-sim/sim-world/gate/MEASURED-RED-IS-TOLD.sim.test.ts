import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './MEASURED-RED-IS-TOLD.js';

test('gate/MEASURED-RED-IS-TOLD passes and is registered green', async () => {
  const root = resolve(import.meta.dir, '../../../..');
  expect(readFileSync(join(root, 'src/ux-sim/worlds/packs/gate/MEASURED-RED-IS-TOLD.yaml'), 'utf8')).toContain('id: MEASURED-RED-IS-TOLD');
  const doc = JSON.parse(readFileSync(join(root, 'src/ux-sim/worlds/expect/gate/MEASURED-RED-IS-TOLD.json'), 'utf8')) as { entries?: Record<string, { expect?: string }> };
  expect(doc.entries?.['gate/MEASURED-RED-IS-TOLD']?.expect).toBe('green');
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-told-'));
  try {
    const ctx = {
      world: 'gate', scenarioId: 'MEASURED-RED-IS-TOLD', seed: 1, engine: 'gate', universeRoot,
      recorder: { event: () => {} }, random: () => 0.5, device: () => { throw new Error('no device'); },
    } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 120_000);
