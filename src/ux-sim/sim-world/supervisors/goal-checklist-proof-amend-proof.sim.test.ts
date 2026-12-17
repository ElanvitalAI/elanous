import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './goal-checklist-proof-amend-proof.js';

test('contract supervisor scene is registered and exercises the checklist proof', async () => {
  const root = resolve(import.meta.dir, '../../../..');
  const id = 'GOAL-CHECKLIST-PROOF-AMEND-PROOF';
  expect(readFileSync(join(root, 'src/ux-sim/worlds/packs/supervisors/goal-checklist-proof-amend-proof.yaml'), 'utf8')).toContain(`id: ${id}`);
  const expectations = JSON.parse(readFileSync(join(root, 'src/ux-sim/worlds/expect/supervisors/goal-checklist-proof-amend-proof.json'), 'utf8'));
  expect(expectations.entries[`supervisors/${id}`].expect).toBe('green');
  expect(simWorldScenarios[0]!.id).toBe(id);
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-supervisor-proof-'));
  try {
    const ctx = { world: 'supervisors', scenarioId: id, seed: 1, engine: 'graph', universeRoot,
      recorder: { event: () => {} }, random: () => 0.5, device: () => { throw new Error('no device'); } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 120_000);
