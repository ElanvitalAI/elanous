import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './HELD-PR-REPAIR-FINDS-A-SEAT.js';

test('supervisors/HELD-PR-REPAIR-FINDS-A-SEAT passes and is registered green', async () => {
  const root = resolve(import.meta.dir, '../../../..');
  expect(readFileSync(join(root, 'src/ux-sim/worlds/packs/supervisors/HELD-PR-REPAIR-FINDS-A-SEAT.yaml'), 'utf8')).toContain('id: HELD-PR-REPAIR-FINDS-A-SEAT');
  const doc = JSON.parse(readFileSync(join(root, 'src/ux-sim/worlds/expect/supervisors/HELD-PR-REPAIR-FINDS-A-SEAT.json'), 'utf8')) as { entries?: Record<string, { expect?: string }> };
  expect(doc.entries?.['supervisors/HELD-PR-REPAIR-FINDS-A-SEAT']?.expect).toBe('green');
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-held-repair-'));
  try {
    const ctx = {
      world: 'supervisors', scenarioId: 'HELD-PR-REPAIR-FINDS-A-SEAT', seed: 1, engine: 'graph', universeRoot,
      recorder: { event: () => {} }, random: () => 0.5, device: () => { throw new Error('no device'); },
    } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 120_000);
