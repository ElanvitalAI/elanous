import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './LIGHT-RULES-SIDE-BY-SIDE.js';

test('gate/LIGHT-RULES-SIDE-BY-SIDE passes and is registered green', async () => {
  const root = resolve(import.meta.dir, '../../../..');
  expect(readFileSync(join(root, 'src/ux-sim/worlds/packs/gate/LIGHT-RULES-SIDE-BY-SIDE.yaml'), 'utf8')).toContain('id: LIGHT-RULES-SIDE-BY-SIDE');
  const doc = JSON.parse(readFileSync(join(root, 'src/ux-sim/worlds/expect/gate/LIGHT-RULES-SIDE-BY-SIDE.json'), 'utf8')) as { entries?: Record<string, { expect?: string }> };
  expect(doc.entries?.['gate/LIGHT-RULES-SIDE-BY-SIDE']?.expect).toBe('green');
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-rules-side-'));
  try {
    const ctx = {
      world: 'gate', scenarioId: 'LIGHT-RULES-SIDE-BY-SIDE', seed: 1, engine: 'gate', universeRoot,
      recorder: { event: () => {} }, random: () => 0.5, device: () => { throw new Error('no device'); },
    } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 120_000);
