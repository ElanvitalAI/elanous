import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './REFILL-DOES-NOT-WAIT.js';

test('fleet/REFILL-DOES-NOT-WAIT passes and is registered green', async () => {
  const root = resolve(import.meta.dir, '../../../..');
  expect(readFileSync(join(root, 'src/ux-sim/worlds/packs/fleet/REFILL-DOES-NOT-WAIT.yaml'), 'utf8')).toContain('id: REFILL-DOES-NOT-WAIT');
  const doc = JSON.parse(readFileSync(join(root, 'src/ux-sim/worlds/expect/fleet/REFILL-DOES-NOT-WAIT.json'), 'utf8')) as { entries?: Record<string, { expect?: string }> };
  expect(doc.entries?.['fleet/REFILL-DOES-NOT-WAIT']?.expect).toBe('green');
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-no-wait-'));
  try {
    const ctx = {
      world: 'fleet', scenarioId: 'REFILL-DOES-NOT-WAIT', seed: 1, engine: 'graph', universeRoot,
      recorder: { event: () => {} }, random: () => 0.5, device: () => { throw new Error('no device'); },
    } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 120_000);
