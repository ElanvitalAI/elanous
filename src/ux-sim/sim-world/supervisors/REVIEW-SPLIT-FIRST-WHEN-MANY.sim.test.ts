import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './REVIEW-SPLIT-FIRST-WHEN-MANY.js';

test('supervisors/REVIEW-SPLIT-FIRST-WHEN-MANY sim scenario passes twice in the same folder and matches shard', async () => {
  const root = resolve(import.meta.dir, '../../../..');
  expect(readFileSync(join(root, 'src/ux-sim/worlds/packs/supervisors/REVIEW-SPLIT-FIRST-WHEN-MANY.yaml'), 'utf8')).toContain('id: REVIEW-SPLIT-FIRST-WHEN-MANY');
  const doc = JSON.parse(readFileSync(join(root, 'src/ux-sim/worlds/expect/supervisors/REVIEW-SPLIT-FIRST-WHEN-MANY.json'), 'utf8')) as { entries?: Record<string, { expect?: string }> };
  expect(doc.entries?.['supervisors/REVIEW-SPLIT-FIRST-WHEN-MANY']?.expect).toBe('green');
  expect(simWorldScenarios.map(s => s.id)).toEqual(['REVIEW-SPLIT-FIRST-WHEN-MANY']);
  const universeRoot = mkdtempSync(join('/tmp', 'sim-split-first-'));
  const events: { kind: string; data: unknown }[] = [];
  try {
    const ctx = { world: 'supervisors', scenarioId: 'REVIEW-SPLIT-FIRST-WHEN-MANY', seed: 1, engine: 'graph', universeRoot,
      recorder: { event: (kind: string, data: unknown) => { events.push({ kind, data }); } }, random: () => 0.5, device: () => { throw new Error('no device'); } } as unknown as SimWorldScenarioContext;
    const run1 = await simWorldScenarios[0]!.run(ctx);
    expect(run1, JSON.stringify(events)).toEqual({ ok: true });
    const run2 = await simWorldScenarios[0]!.run({ ...ctx, seed: 2 });
    expect(run2, JSON.stringify(events)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});
