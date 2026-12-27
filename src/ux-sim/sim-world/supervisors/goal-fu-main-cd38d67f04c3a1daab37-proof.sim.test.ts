import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './goal-land-repair-49512-proof.js';

test('synthetic historical failure ID follows its linked goal through retry and closure', async () => {
  expect(simWorldScenarios.map(s => s.id)).toEqual(['GOAL-LAND-REPAIR-49512-PROOF']);
  const universeRoot = mkdtempSync(join(tmpdir(), 'land-repair-49512-proof-'));
  try {
    const events: { name: string; data: unknown }[] = [];
    const ctx = { world: 'supervisors', scenarioId: 'GOAL-LAND-REPAIR-49512-PROOF', seed: 1, engine: 'graph', universeRoot,
      recorder: { event(name: string, data: unknown) { events.push({ name, data }); } }, random: () => 0.5, device: () => { throw new Error('no device'); } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    expect(events.find(event => event.name === 'closed')?.data).toMatchObject({ id: '34210B1923F016CB17EA-39', status: 'closed' });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 60_000);
