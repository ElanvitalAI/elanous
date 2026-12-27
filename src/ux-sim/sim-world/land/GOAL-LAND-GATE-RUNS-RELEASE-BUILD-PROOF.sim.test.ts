import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GOAL-LAND-GATE-RUNS-RELEASE-BUILD-PROOF.js';

test('GOAL-LAND-GATE-RUNS-RELEASE-BUILD-PROOF: real bundle build and real daemon port gate refuse broken landings', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'land-gate-release-'));
  const events: Array<{ name: string; data: Record<string, unknown> }> = [];
  const recorder = { event(name: string, data: Record<string, unknown>) { events.push({ name, data }); } } as unknown as SimWorldScenarioContext['recorder'];
  try {
    for (const scenario of simWorldScenarios) {
      const res = await scenario.run({ world: 'land', scenarioId: scenario.id, engine: 'legacy', seed: 1, universeRoot, readProduct: () => { throw new Error('Unexpected product read'); }, random: () => 0,
        device: () => { throw new Error('no device'); }, recorder });
      expect(res).toEqual({ ok: true });
    }
    expect(events.map((e) => e.name)).toEqual(['land.release-gates']);
    expect(events[0]!.data).toMatchObject({ broken: false, repaired: true, port: false, portNamed: true, unavailable: true });
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
}, 120_000);
