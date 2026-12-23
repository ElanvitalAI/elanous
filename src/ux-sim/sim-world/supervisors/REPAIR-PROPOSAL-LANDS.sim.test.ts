import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './REPAIR-PROPOSAL-LANDS.js';

test('supervisors/REPAIR-PROPOSAL-LANDS passes and is registered green', async () => {
  const root = resolve(import.meta.dir, '../../../..');
  expect(readFileSync(join(root, 'src/ux-sim/worlds/packs/supervisors/REPAIR-PROPOSAL-LANDS.yaml'), 'utf8')).toContain('id: REPAIR-PROPOSAL-LANDS');
  const doc = JSON.parse(readFileSync(join(root, 'src/ux-sim/worlds/expect/supervisors/REPAIR-PROPOSAL-LANDS.json'), 'utf8')) as { entries?: Record<string, { expect?: string }> };
  expect(doc.entries?.['supervisors/REPAIR-PROPOSAL-LANDS']?.expect).toBe('green');
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-proposal-lands-'));
  try {
    const ctx = {
      world: 'supervisors', scenarioId: 'REPAIR-PROPOSAL-LANDS', seed: 1, engine: 'graph', universeRoot,
      recorder: { event: () => {} }, random: () => 0.5, device: () => { throw new Error('no device'); },
    } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 120_000);
