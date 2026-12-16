import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { intentTokenScene, simWorldScenarios } from './PREGATE-REREQUEST-INTENT-TOKEN.js';

test('supervisors/PREGATE-REREQUEST-INTENT-TOKEN sim scenario passes and matches shard', async () => {
  const root = resolve(import.meta.dir, '../../../..');
  expect(readFileSync(join(root, 'src/ux-sim/worlds/packs/supervisors/PREGATE-REREQUEST-INTENT-TOKEN.yaml'), 'utf8')).toContain('id: PREGATE-REREQUEST-INTENT-TOKEN');
  const doc = JSON.parse(readFileSync(join(root, 'src/ux-sim/worlds/expect/supervisors/PREGATE-REREQUEST-INTENT-TOKEN.json'), 'utf8')) as { entries?: Record<string, { expect?: string }> };
  expect(doc.entries?.['supervisors/PREGATE-REREQUEST-INTENT-TOKEN']?.expect).toBe('green');
  expect(simWorldScenarios.map(s => s.id)).toEqual(['PREGATE-REREQUEST-INTENT-TOKEN']);
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-pregate-reask-'));
  const events: Array<{ type: string; data: unknown }> = [];
  try {
    const ctx = {
      world: 'supervisors', scenarioId: 'PREGATE-REREQUEST-INTENT-TOKEN', seed: 1, engine: 'graph', universeRoot,
      recorder: { event: (type: string, data: unknown) => { events.push({ type, data }); } },
      random: () => 0.5, device: () => { throw new Error('no device'); },
    } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    expect(events.map(e => e.type)).toEqual(['pregate.rerequest.intent-token']);
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 120_000);

test('the scene reports no failure and observes the #46480 replay', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'sim-pregate-reask-obs-'));
  try {
    const { fails, observed } = await intentTokenScene(dir);
    expect(fails).toEqual([]);
    expect(observed['U1 tokenless: answered 1 · launched 0']).toEqual([1, 0]);
    expect(observed['U1 token: answered 0 · launched once']).toEqual([undefined, 1]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
}, 120_000);
