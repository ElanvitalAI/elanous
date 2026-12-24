import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './BRAKE-NEEDS-ANOTHER-BRAIN.js';

test('fleet/BRAKE-NEEDS-ANOTHER-BRAIN passes and is registered green', async () => {
  const root = resolve(import.meta.dir, '../../../..');
  expect(readFileSync(join(root, 'src/ux-sim/worlds/packs/fleet/BRAKE-NEEDS-ANOTHER-BRAIN.yaml'), 'utf8')).toContain('id: BRAKE-NEEDS-ANOTHER-BRAIN');
  const doc = JSON.parse(readFileSync(join(root, 'src/ux-sim/worlds/expect/fleet/BRAKE-NEEDS-ANOTHER-BRAIN.json'), 'utf8')) as { entries?: Record<string, { expect?: string }> };
  expect(doc.entries?.['fleet/BRAKE-NEEDS-ANOTHER-BRAIN']?.expect).toBe('green');
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-brake-'));
  try {
    const ctx = {
      world: 'fleet', scenarioId: 'BRAKE-NEEDS-ANOTHER-BRAIN', seed: 1, engine: 'fleet', universeRoot,
      recorder: { event: () => {} }, random: () => 0.5, device: () => { throw new Error('no device'); },
    } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 120_000);
