import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './weave-captain-fleet.js';

test('the captain-fleet weave scene is green and registered', async () => {
  const root = resolve(import.meta.dir, '../../../..'), id = 'WEAVE-CAPTAIN-FLEET-TEMPLATE';
  expect(readFileSync(join(root, `src/ux-sim/worlds/packs/fleet/${id.toLowerCase()}.yaml`), 'utf8')).toContain(`id: ${id}`);
  expect(readFileSync(join(root, `graphs/unions/templates/weave/captain-fleet.yaml`), 'utf8')).toContain('id: captain-fleet');
  const doc = JSON.parse(readFileSync(join(root, `src/ux-sim/worlds/expect/fleet/${id.toLowerCase()}.json`), 'utf8'));
  expect(doc.entries[`fleet/${id}`].expect).toBe('green');
  const universeRoot = mkdtempSync(join(tmpdir(), 'captain-fleet-')), events: unknown[] = [];
  try {
    const ctx = { world: 'fleet', scenarioId: id, seed: 1, engine: 'graph', universeRoot, recorder: { event: (_: string, row: unknown) => events.push(row) }, random: () => 0.5, device: () => { throw new Error('no device'); } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    expect(events.length).toBeGreaterThanOrEqual(2);
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 240_000);
