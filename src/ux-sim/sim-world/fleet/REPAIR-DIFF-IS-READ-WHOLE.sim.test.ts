import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './REPAIR-DIFF-IS-READ-WHOLE.js';

test('fleet/REPAIR-DIFF-IS-READ-WHOLE passes with two seeds and is registered green', async () => {
  const root = resolve(import.meta.dir, '../../../..');
  expect(readFileSync(join(root, 'src/ux-sim/worlds/packs/fleet/REPAIR-DIFF-IS-READ-WHOLE.yaml'), 'utf8')).toContain('id: REPAIR-DIFF-IS-READ-WHOLE');
  expect(JSON.parse(readFileSync(join(root, 'src/ux-sim/worlds/expect/fleet/REPAIR-DIFF-IS-READ-WHOLE.json'), 'utf8')).entries['fleet/REPAIR-DIFF-IS-READ-WHOLE'].expect).toBe('green');
  for (const seed of [1, 2]) {
    const universeRoot = mkdtempSync(join(tmpdir(), `repair-diff-whole-${seed}-`));
    try {
      const ctx = { world: 'fleet', scenarioId: 'REPAIR-DIFF-IS-READ-WHOLE', seed, engine: 'graph', universeRoot,
        recorder: { event: () => {} }, random: () => 0.5, device: () => { throw new Error('no device'); } } as unknown as SimWorldScenarioContext;
      expect(await simWorldScenarios[0]!.run(ctx)).toMatchObject({ ok: true, seed });
    } finally { rmSync(universeRoot, { recursive: true, force: true }); }
  }
}, 120_000);
