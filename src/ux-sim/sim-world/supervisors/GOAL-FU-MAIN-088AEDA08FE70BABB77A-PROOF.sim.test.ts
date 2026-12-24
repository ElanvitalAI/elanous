import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GOAL-FU-MAIN-088AEDA08FE70BABB77A-PROOF.js';

test('recovery proof is registered and executes', async () => {
  const id = 'GOAL-FU-MAIN-088AEDA08FE70BABB77A-PROOF';
  const root = resolve(import.meta.dir, '../../../..');
  expect(readFileSync(join(root, `src/ux-sim/worlds/packs/supervisors/${id}.yaml`), 'utf8')).toContain(`id: ${id}`);
  const table = JSON.parse(readFileSync(join(root, `src/ux-sim/worlds/expect/supervisors/${id}.json`), 'utf8'));
  expect(table.entries[`supervisors/${id}`].expect).toBe('green');
  const universeRoot = mkdtempSync(join(tmpdir(), 'recovery-proof-'));
  try {
    const ctx = { world: 'supervisors', scenarioId: id, seed: 1, engine: 'graph', universeRoot, recorder: { event() {} }, random: () => 0.5, device: () => { throw Error('unexpected device'); } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 60_000);
