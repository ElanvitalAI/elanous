import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import {
  ALL_INVENTORY_EVENTS,
  runPrInventoryEvents,
  simWorldScenarios,
} from './goal-sim-pr-inventory-events-proof.js';

test('supervisors/GOAL-SIM-PR-INVENTORY-EVENTS-PROOF sim scenario passes E1-E9 and matches pack/expect', async () => {
  const root = resolve(import.meta.dir, '../../../..');
  expect(readFileSync(join(root, 'src/ux-sim/worlds/packs/supervisors/goal-sim-pr-inventory-events-proof.yaml'), 'utf8'))
    .toContain('id: GOAL-SIM-PR-INVENTORY-EVENTS-PROOF');
  const doc = JSON.parse(readFileSync(join(root, 'src/ux-sim/worlds/expect/supervisors/goal-sim-pr-inventory-events-proof.json'), 'utf8')) as {
    entries?: Record<string, { expect?: string }>;
  };
  expect(doc.entries?.['supervisors/GOAL-SIM-PR-INVENTORY-EVENTS-PROOF']?.expect).toBe('green');
  expect(simWorldScenarios.map(s => s.id)).toEqual(['GOAL-SIM-PR-INVENTORY-EVENTS-PROOF']);

  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-pr-inv-events-'));
  const events: Array<{ type: string; data: unknown }> = [];
  try {
    const ctx = {
      world: 'supervisors',
      scenarioId: 'GOAL-SIM-PR-INVENTORY-EVENTS-PROOF',
      seed: 1,
      engine: 'graph',
      universeRoot,
      recorder: { event: (type: string, data: unknown) => { events.push({ type, data }); } },
      random: () => 0.5,
      device: () => { throw new Error('no device'); },
    } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    expect(events.map(e => e.type)).toEqual(['pr-inventory-events', 'simkit.metric']);
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
}, 30_000);

test('each event E1-E9 goes RED when its repair is switched off', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'sim-pr-inv-off-'));
  try {
    for (const id of ALL_INVENTORY_EVENTS) {
      const off = await runPrInventoryEvents(dir, { events: [id], repairOff: [id] });
      expect(off.ok).toBe(false);
      expect(off.failures.some(f => f.startsWith(`${id}:`))).toBe(true);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('mixed event subset (E1 + E3 + E7) is GREEN when repairs on and RED when any repair is off', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'sim-pr-inv-mix-'));
  try {
    const mix = ['E1', 'E3', 'E7'] as const;
    const on = await runPrInventoryEvents(dir, { events: mix });
    expect(on.ok).toBe(true);
    expect(Object.keys(on.results)).toEqual(['E1', 'E3', 'E7']);

    const offE3 = await runPrInventoryEvents(dir, { events: mix, repairOff: ['E3'] });
    expect(offE3.ok).toBe(false);
    expect(offE3.failures[0]).toMatch(/^E3:/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
