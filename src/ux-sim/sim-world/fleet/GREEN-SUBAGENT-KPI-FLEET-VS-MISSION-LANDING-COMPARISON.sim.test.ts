import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GREEN-SUBAGENT-KPI-FLEET-VS-MISSION-LANDING-COMPARISON.js';

test('fleet/GREEN-SUBAGENT-KPI-FLEET-VS-MISSION-LANDING-COMPARISON', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'landing-comparison-'));
  try {
    const ctx = { world: 'fleet', scenarioId: 'GREEN-SUBAGENT-KPI-FLEET-VS-MISSION-LANDING-COMPARISON', seed: 1, engine: 'graph', universeRoot, recorder: { event: () => {} }, random: () => 0.5 } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 120000);
