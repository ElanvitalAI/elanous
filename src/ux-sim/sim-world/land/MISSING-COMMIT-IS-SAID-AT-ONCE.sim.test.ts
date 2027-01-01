import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './MISSING-COMMIT-IS-SAID-AT-ONCE.js';

test('land/MISSING-COMMIT-IS-SAID-AT-ONCE passes and is registered green', async () => {
  const root = resolve(import.meta.dir, '../../../..');
  expect(readFileSync(join(root, 'src/ux-sim/worlds/packs/land/MISSING-COMMIT-IS-SAID-AT-ONCE.yaml'), 'utf8')).toContain('id: MISSING-COMMIT-IS-SAID-AT-ONCE');
  const doc = JSON.parse(readFileSync(join(root, 'src/ux-sim/worlds/expect/land/MISSING-COMMIT-IS-SAID-AT-ONCE.json'), 'utf8')) as { entries?: Record<string, { expect?: string }> };
  expect(doc.entries?.['land/MISSING-COMMIT-IS-SAID-AT-ONCE']?.expect).toBe('green');
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-missing-'));
  try {
    const ctx = {
      world: 'land', scenarioId: 'MISSING-COMMIT-IS-SAID-AT-ONCE', seed: 1, engine: 'land', universeRoot,
      recorder: { event: () => {} }, random: () => 0.5, device: () => { throw new Error('no device'); },
    } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 120_000);
