import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './WEAVE-WORDS-AND-OUR-RECIPES.js';

test('graph/WEAVE-WORDS-AND-OUR-RECIPES passes and is registered green', async () => {
  const root = resolve(import.meta.dir, '../../../..');
  expect(readFileSync(join(root, 'src/ux-sim/worlds/packs/graph/WEAVE-WORDS-AND-OUR-RECIPES.yaml'), 'utf8')).toContain('id: WEAVE-WORDS-AND-OUR-RECIPES');
  const doc = JSON.parse(readFileSync(join(root, 'src/ux-sim/worlds/expect/graph/WEAVE-WORDS-AND-OUR-RECIPES.json'), 'utf8')) as { entries?: Record<string, { expect?: string }> };
  expect(doc.entries?.['graph/WEAVE-WORDS-AND-OUR-RECIPES']?.expect).toBe('green');
  const universeRoot = mkdtempSync(join(root, 'weave-scene-test-'));
  try {
    const ctx = { world: 'graph', scenarioId: 'WEAVE-WORDS-AND-OUR-RECIPES', seed: 1, engine: 'graph', universeRoot,
      recorder: { event: () => {} }, random: () => 0.5, device: () => { throw new Error('no device'); },
    } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 120_000);
