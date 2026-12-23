import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './LAND-REVIEW-FIRST-PATHS.js';

test('supervisors/LAND-REVIEW-FIRST-PATHS passes and is registered green', async () => {
  const root = resolve(import.meta.dir, '../../../..');
  expect(readFileSync(join(root, 'src/ux-sim/worlds/packs/supervisors/LAND-REVIEW-FIRST-PATHS.yaml'), 'utf8')).toContain('id: LAND-REVIEW-FIRST-PATHS');
  const doc = JSON.parse(readFileSync(join(root, 'src/ux-sim/worlds/expect/supervisors/LAND-REVIEW-FIRST-PATHS.json'), 'utf8')) as { entries?: Record<string, { expect?: string }> };
  expect(doc.entries?.['supervisors/LAND-REVIEW-FIRST-PATHS']?.expect).toBe('green');
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-review-first-'));
  try {
    const ctx = {
      world: 'supervisors', scenarioId: 'LAND-REVIEW-FIRST-PATHS', seed: 1, engine: 'graph', universeRoot,
      recorder: { event: () => {} }, random: () => 0.5, device: () => { throw new Error('no device'); },
    } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 120_000);
