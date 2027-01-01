import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { productReader } from '../product-files.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GOAL-LAND-REPAIR-53618-PROOF.js';

test('shell repair scenes and landing admission use the real paths', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'land-repair-53618-'));
  try {
    const events: string[] = [];
    const recorder = { event(name: string) { events.push(name); } } as unknown as SimWorldScenarioContext['recorder'];
    const result = await simWorldScenarios[0]!.run({
      universeRoot, world: 'supervisors', scenarioId: 'GOAL-LAND-REPAIR-53618-PROOF', engine: 'legacy', seed: 1,
      random: () => 0, device: () => { throw new Error('no device'); },
      readProduct: productReader(resolve(import.meta.dir, '../../../..'), recorder, new Set()), recorder,
    });
    expect(result).toEqual({ ok: true });
    expect(events.filter(name => name === 'land.repair.53618')).toHaveLength(5);
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 120_000);
