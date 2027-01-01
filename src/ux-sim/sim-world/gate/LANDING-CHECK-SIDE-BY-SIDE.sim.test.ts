import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './LANDING-CHECK-SIDE-BY-SIDE.js';

test('gate/LANDING-CHECK-SIDE-BY-SIDE passes and is registered green', async () => {
  const root = resolve(import.meta.dir, '../../../..');
  expect(readFileSync(join(root, 'src/ux-sim/worlds/packs/gate/LANDING-CHECK-SIDE-BY-SIDE.yaml'), 'utf8')).toContain('id: LANDING-CHECK-SIDE-BY-SIDE');
  const doc = JSON.parse(readFileSync(join(root, 'src/ux-sim/worlds/expect/gate/LANDING-CHECK-SIDE-BY-SIDE.json'), 'utf8')) as { entries?: Record<string, { expect?: string }> };
  expect(doc.entries?.['gate/LANDING-CHECK-SIDE-BY-SIDE']?.expect).toBe('green');
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-side-'));
  try {
    const ctx = {
      world: 'gate', scenarioId: 'LANDING-CHECK-SIDE-BY-SIDE', seed: 1, engine: 'gate', universeRoot,
      recorder: { event: () => {} }, random: () => 0.5, device: () => { throw new Error('no device'); },
    } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 120_000);
