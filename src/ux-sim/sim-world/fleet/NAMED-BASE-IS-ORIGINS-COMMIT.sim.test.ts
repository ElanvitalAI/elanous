import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './NAMED-BASE-IS-ORIGINS-COMMIT.js';

test('fleet/NAMED-BASE-IS-ORIGINS-COMMIT passes and is registered green', async () => {
  const root = resolve(import.meta.dir, '../../../..');
  expect(readFileSync(join(root, 'src/ux-sim/worlds/packs/fleet/NAMED-BASE-IS-ORIGINS-COMMIT.yaml'), 'utf8')).toContain('id: NAMED-BASE-IS-ORIGINS-COMMIT');
  const doc = JSON.parse(readFileSync(join(root, 'src/ux-sim/worlds/expect/fleet/NAMED-BASE-IS-ORIGINS-COMMIT.json'), 'utf8')) as { entries?: Record<string, { expect?: string }> };
  expect(doc.entries?.['fleet/NAMED-BASE-IS-ORIGINS-COMMIT']?.expect).toBe('green');
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-named-base-'));
  try {
    const ctx = {
      world: 'fleet', scenarioId: 'NAMED-BASE-IS-ORIGINS-COMMIT', seed: 1, engine: 'fleet', universeRoot,
      recorder: { event: () => {} }, random: () => 0.5, device: () => { throw new Error('no device'); },
    } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 120_000);
