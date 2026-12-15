import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GOAL-LAND-REVIEW-FAIL-BLOCKS-AT-MERGE-PROOF.js';

test('supervisors/GOAL-LAND-REVIEW-FAIL-BLOCKS-AT-MERGE-PROOF passes and is registered green', async () => {
  const root = resolve(import.meta.dir, '../../../..');
  const pack = readFileSync(join(root, 'src/ux-sim/worlds/packs/supervisors/GOAL-LAND-REVIEW-FAIL-BLOCKS-AT-MERGE-PROOF.yaml'), 'utf8');
  expect(pack).toContain('id: GOAL-LAND-REVIEW-FAIL-BLOCKS-AT-MERGE-PROOF');
  const doc = JSON.parse(readFileSync(join(root, 'src/ux-sim/worlds/expect/supervisors/GOAL-LAND-REVIEW-FAIL-BLOCKS-AT-MERGE-PROOF.json'), 'utf8')) as { entries?: Record<string, { expect?: string }> };
  expect(doc.entries?.['supervisors/GOAL-LAND-REVIEW-FAIL-BLOCKS-AT-MERGE-PROOF']?.expect).toBe('green');
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-land-review-fail-at-merge-'));
  try {
    const events: { name: string; data: unknown }[] = [];
    const ctx = {
      world: 'supervisors', scenarioId: 'GOAL-LAND-REVIEW-FAIL-BLOCKS-AT-MERGE-PROOF', seed: 1, engine: 'graph', universeRoot,
      recorder: { event: (name: string, data: unknown) => { events.push({ name, data }); } },
      random: () => 0.5, device: () => { throw new Error('no device'); },
    } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    expect(events.find(e => e.name === 'simkit.metric')?.data).toEqual({ name: 'review-fail-merged', shipped: 0, mutation: 2 });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 60_000);
