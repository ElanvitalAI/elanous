import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GOAL-WIN-UIACCESS-BROKER-SIGNED-PROOF.js';

for (const scenario of simWorldScenarios) test(scenario.id, async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'uiaccess-'));
  try {
    const recorder = { event() {} } as unknown as SimWorldScenarioContext['recorder'];
    expect(await scenario.run({ world: 'desktop', scenarioId: scenario.id, engine: 'legacy', seed: 1,
      universeRoot, random: () => 0, device: () => { throw new Error('Unexpected device'); }, recorder })).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});
