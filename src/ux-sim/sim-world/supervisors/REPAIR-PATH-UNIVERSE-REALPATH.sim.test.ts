import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './REPAIR-PATH-UNIVERSE-REALPATH.js';

test('supervisors/REPAIR-PATH-UNIVERSE-REALPATH passes and is registered green', async () => {
  const root = resolve(import.meta.dir, '../../../..');
  expect(readFileSync(join(root, 'src/ux-sim/worlds/packs/supervisors/REPAIR-PATH-UNIVERSE-REALPATH.yaml'), 'utf8')).toContain('id: REPAIR-PATH-UNIVERSE-REALPATH');
  const doc = JSON.parse(readFileSync(join(root, 'src/ux-sim/worlds/expect/supervisors/REPAIR-PATH-UNIVERSE-REALPATH.json'), 'utf8')) as { entries?: Record<string, { expect?: string }> };
  expect(doc.entries?.['supervisors/REPAIR-PATH-UNIVERSE-REALPATH']?.expect).toBe('green');
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-repair-realpath-'));
  try {
    const ctx = {
      world: 'supervisors', scenarioId: 'REPAIR-PATH-UNIVERSE-REALPATH', seed: 1, engine: 'graph', universeRoot,
      recorder: { event: () => {} }, random: () => 0.5, device: () => { throw new Error('no device'); },
    } as unknown as SimWorldScenarioContext;
    const r = await simWorldScenarios[0]!.run(ctx);
    expect(r).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 180_000);
