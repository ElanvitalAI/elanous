import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './rtcu-desktop-scenario-suite.js';

test('RTCU-DESKTOP-SCENARIO-SUITE runs the release cut proof under the cell scene ID', async () => {
  expect(simWorldScenarios.map(s => s.id)).toEqual(['RTCU-DESKTOP-SCENARIO-SUITE']);
  const events: string[] = [];
  const recorder = { event(name: string) { events.push(name); } } as unknown as SimWorldScenarioContext['recorder'];
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-cross-os-cell-'));
  try {
    const scenario = simWorldScenarios[0]!;
    expect(await scenario.run({
      world: 'desktop', scenarioId: scenario.id, engine: 'legacy', seed: 1, universeRoot,
      random: () => 0, device: () => { throw new Error('no device'); }, readProduct: () => { throw new Error('Unexpected product read'); }, recorder,
    })).toEqual({ ok: true });
    expect(events).toEqual(['suite', 'simkit.metric']);
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
});
