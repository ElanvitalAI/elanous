import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './CONDUCTOR-READS-PR-OVER-REST.js';

test('fleet/CONDUCTOR-READS-PR-OVER-REST passes and is registered green', async () => {
  const root = resolve(import.meta.dir, '../../../..');
  expect(readFileSync(join(root, 'src/ux-sim/worlds/packs/fleet/CONDUCTOR-READS-PR-OVER-REST.yaml'), 'utf8')).toContain('id: CONDUCTOR-READS-PR-OVER-REST');
  const doc = JSON.parse(readFileSync(join(root, 'src/ux-sim/worlds/expect/fleet/CONDUCTOR-READS-PR-OVER-REST.json'), 'utf8')) as { entries?: Record<string, { expect?: string }> };
  expect(doc.entries?.['fleet/CONDUCTOR-READS-PR-OVER-REST']?.expect).toBe('green');
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-pr-rest-'));
  try {
    const ctx = {
      world: 'fleet', scenarioId: 'CONDUCTOR-READS-PR-OVER-REST', seed: 1, engine: 'graph', universeRoot,
      recorder: { event: () => {} }, random: () => 0.5, device: () => { throw new Error('no device'); },
    } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 120_000);
