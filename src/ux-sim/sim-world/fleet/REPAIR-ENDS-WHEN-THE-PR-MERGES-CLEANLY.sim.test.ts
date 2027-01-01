import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './REPAIR-ENDS-WHEN-THE-PR-MERGES-CLEANLY.js';

for (const seed of [1, 2]) test(`fleet/REPAIR-ENDS-WHEN-THE-PR-MERGES-CLEANLY seed ${seed}`, async () => {
  const repo = resolve(import.meta.dir, '../../../..');
  expect(readFileSync(join(repo, 'src/ux-sim/worlds/packs/fleet/REPAIR-ENDS-WHEN-THE-PR-MERGES-CLEANLY.yaml'), 'utf8')).toContain('id: REPAIR-ENDS-WHEN-THE-PR-MERGES-CLEANLY');
  const expected = JSON.parse(readFileSync(join(repo, 'src/ux-sim/worlds/expect/fleet/REPAIR-ENDS-WHEN-THE-PR-MERGES-CLEANLY.json'), 'utf8'));
  expect(expected.entries['fleet/REPAIR-ENDS-WHEN-THE-PR-MERGES-CLEANLY'].expect).toBe('green');
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-repair-ends-'));
  try {
    const ctx = { world: 'fleet', scenarioId: 'REPAIR-ENDS-WHEN-THE-PR-MERGES-CLEANLY', seed, engine: 'graph', universeRoot,
      recorder: { event: () => {} }, random: () => 0.5, device: () => { throw new Error('no device'); } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 120_000);
