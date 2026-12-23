import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './FLEET-PR-REGISTERS-ITSELF.js';

test('supervisors/FLEET-PR-REGISTERS-ITSELF passes and is registered green', async () => {
  const root = resolve(import.meta.dir, '../../../..');
  expect(readFileSync(join(root, 'src/ux-sim/worlds/packs/supervisors/FLEET-PR-REGISTERS-ITSELF.yaml'), 'utf8')).toContain('id: FLEET-PR-REGISTERS-ITSELF');
  const doc = JSON.parse(readFileSync(join(root, 'src/ux-sim/worlds/expect/supervisors/FLEET-PR-REGISTERS-ITSELF.json'), 'utf8')) as { entries?: Record<string, { expect?: string }> };
  expect(doc.entries?.['supervisors/FLEET-PR-REGISTERS-ITSELF']?.expect).toBe('green');
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-proposal-lands-'));
  try {
    const ctx = {
      world: 'supervisors', scenarioId: 'FLEET-PR-REGISTERS-ITSELF', seed: 1, engine: 'graph', universeRoot,
      recorder: { event: () => {} }, random: () => 0.5, device: () => { throw new Error('no device'); },
    } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 120_000);
