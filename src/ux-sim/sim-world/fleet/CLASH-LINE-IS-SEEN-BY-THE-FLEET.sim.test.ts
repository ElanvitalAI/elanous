import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './CLASH-LINE-IS-SEEN-BY-THE-FLEET.js';

test('fleet/CLASH-LINE-IS-SEEN-BY-THE-FLEET passes and is registered green', async () => {
  const root = resolve(import.meta.dir, '../../../..');
  expect(readFileSync(join(root, 'src/ux-sim/worlds/packs/fleet/CLASH-LINE-IS-SEEN-BY-THE-FLEET.yaml'), 'utf8')).toContain('id: CLASH-LINE-IS-SEEN-BY-THE-FLEET');
  const doc = JSON.parse(readFileSync(join(root, 'src/ux-sim/worlds/expect/fleet/CLASH-LINE-IS-SEEN-BY-THE-FLEET.json'), 'utf8')) as { entries?: Record<string, { expect?: string }> };
  expect(doc.entries?.['fleet/CLASH-LINE-IS-SEEN-BY-THE-FLEET']?.expect).toBe('green');
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-repairs-ahead-'));
  try {
    const ctx = {
      world: 'fleet', scenarioId: 'CLASH-LINE-IS-SEEN-BY-THE-FLEET', seed: 1, engine: 'graph', universeRoot,
      recorder: { event: () => {} }, random: () => 0.5, device: () => { throw new Error('no device'); },
    } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 120_000);
