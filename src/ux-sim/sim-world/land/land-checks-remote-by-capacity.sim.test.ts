import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './land-checks-remote-by-capacity.js';

test('remote landing checks select fixture hosts by capacity and run remotely', async () => {
  const root = resolve(import.meta.dir, '../../../..');
  const pack = readFileSync(join(root, 'src/ux-sim/worlds/packs/land/land-checks-remote-by-capacity.yaml'), 'utf8');
  expect(pack).toContain('id: LAND-CHECKS-REMOTE-BY-CAPACITY');
  expect(simWorldScenarios.map(scene => scene.id)).toEqual(['LAND-CHECKS-REMOTE-BY-CAPACITY']);
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-land-checks-'));
  try {
    const events: { kind: string; data: unknown }[] = [];
    const ctx = {
      world: 'land', scenarioId: 'LAND-CHECKS-REMOTE-BY-CAPACITY', seed: 1, engine: 'graph', universeRoot,
      recorder: { event: (kind: string, data: unknown) => events.push({ kind, data }) },
      random: () => 0.5,
      device: () => { throw new Error('no device'); },
    } as unknown as SimWorldScenarioContext;
    const result = await simWorldScenarios[0]!.run(ctx);
    expect(result).toEqual({ ok: true });
    expect(events.filter(event => event.kind === 'done-when')).toHaveLength(6);
    expect(events.filter(event => event.kind === 'done-when').every(event => (event.data as { pass: boolean }).pass)).toBe(true);
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
}, 60_000);
