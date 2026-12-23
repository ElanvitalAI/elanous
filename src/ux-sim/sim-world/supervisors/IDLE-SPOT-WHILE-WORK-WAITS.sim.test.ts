import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenario, SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios as idleSpot } from './IDLE-SPOT-WHILE-WORK-WAITS.js';
import { simWorldScenarios as spotPrep } from './SPOT-PREP-ACROSS-INSTALL.js';

async function runScenario(scenario: SimWorldScenario, prefix: string) {
  const universeRoot = mkdtempSync(join(tmpdir(), prefix));
  try {
    const ctx = {
      world: 'supervisors',
      scenarioId: scenario.id,
      seed: 1,
      engine: 'graph',
      universeRoot,
      recorder: { event: () => {} },
      random: () => 0.5,
      device: () => { throw new Error('no device'); },
    } as unknown as SimWorldScenarioContext;
    expect(await scenario.run(ctx)).toEqual({ ok: true });
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
}

test('supervisors/IDLE-SPOT-WHILE-WORK-WAITS keeps launching and asks for repair while work waits', async () => {
  expect(idleSpot.map(s => s.id)).toEqual(['IDLE-SPOT-WHILE-WORK-WAITS']);
  await runScenario(idleSpot[0]!, 'sim-idle-spot-');
}, 60_000);

test('supervisors/SPOT-PREP-ACROSS-INSTALL keeps launch version without rebuilding when HQ installs meanwhile', async () => {
  expect(spotPrep.map(s => s.id)).toEqual(['SPOT-PREP-ACROSS-INSTALL']);
  await runScenario(spotPrep[0]!, 'sim-spot-prep-');
}, 120_000);
