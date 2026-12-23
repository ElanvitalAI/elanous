import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './ROUND-ASKS-TOGETHER.js';

test('fleet/ROUND-ASKS-TOGETHER passes and is registered green', async () => {
  const root = resolve(import.meta.dir, '../../../..');
  expect(readFileSync(join(root, 'src/ux-sim/worlds/packs/fleet/ROUND-ASKS-TOGETHER.yaml'), 'utf8')).toContain('id: ROUND-ASKS-TOGETHER');
  const doc = JSON.parse(readFileSync(join(root, 'src/ux-sim/worlds/expect/fleet/ROUND-ASKS-TOGETHER.json'), 'utf8')) as { entries?: Record<string, { expect?: string }> };
  expect(doc.entries?.['fleet/ROUND-ASKS-TOGETHER']?.expect).toBe('green');
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-round-asks-'));
  try {
    const ctx = {
      world: 'fleet', scenarioId: 'ROUND-ASKS-TOGETHER', seed: 1, engine: 'graph', universeRoot,
      recorder: { event: () => {} }, random: () => 0.5, device: () => { throw new Error('no device'); },
    } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 120_000);
