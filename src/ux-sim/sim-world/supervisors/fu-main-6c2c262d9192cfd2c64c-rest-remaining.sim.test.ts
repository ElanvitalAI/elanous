import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './fu-main-6c2c262d9192cfd2c64c-rest-remaining.js';

test('the registered supervisor scene measures the real steward tick', async () => {
  const root = resolve(import.meta.dir, '../../../..');
  const id = 'FU-MAIN-6C2C262D9192CFD2C64C-REST-REMAINING';
  expect(readFileSync(join(root, 'src/ux-sim/worlds/packs/supervisors/fu-main-6c2c262d9192cfd2c64c-rest-remaining.yaml'), 'utf8')).toContain(`id: ${id}`);
  const expectations = JSON.parse(readFileSync(join(root, 'src/ux-sim/worlds/expect/supervisors/fu-main-6c2c262d9192cfd2c64c-rest-remaining.json'), 'utf8'));
  expect(expectations.entries[`supervisors/${id}`].expect).toBe('green');
  expect(simWorldScenarios[0]!.id).toBe(id);
  const universeRoot = mkdtempSync(join(tmpdir(), 'steward-proof-'));
  try {
    const ctx = { world: 'supervisors', scenarioId: id, seed: 1, engine: 'graph', universeRoot,
      recorder: { event: () => {} }, random: () => 0.5, device: () => { throw new Error('no device'); } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});
