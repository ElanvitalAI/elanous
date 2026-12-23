import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './RED-REPAIR-STARTS-NOW.js';

test('fleet/RED-REPAIR-STARTS-NOW passes and is registered green', async () => {
  const root = resolve(import.meta.dir, '../../../..');
  expect(readFileSync(join(root, 'src/ux-sim/worlds/packs/fleet/RED-REPAIR-STARTS-NOW.yaml'), 'utf8')).toContain('id: RED-REPAIR-STARTS-NOW');
  const doc = JSON.parse(readFileSync(join(root, 'src/ux-sim/worlds/expect/fleet/RED-REPAIR-STARTS-NOW.json'), 'utf8')) as { entries?: Record<string, { expect?: string }> };
  expect(doc.entries?.['fleet/RED-REPAIR-STARTS-NOW']?.expect).toBe('green');
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-repairs-ahead-'));
  try {
    const ctx = {
      world: 'fleet', scenarioId: 'RED-REPAIR-STARTS-NOW', seed: 1, engine: 'graph', universeRoot,
      recorder: { event: () => {} }, random: () => 0.5, device: () => { throw new Error('no device'); },
    } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 120_000);
