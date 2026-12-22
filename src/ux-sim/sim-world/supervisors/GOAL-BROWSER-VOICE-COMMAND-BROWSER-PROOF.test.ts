import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadSimWorldPack, SIM_WORLD_PACK_ROOT } from '../kernel.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GOAL-BROWSER-VOICE-COMMAND-BROWSER-PROOF.js';
import expectations from '../../worlds/expect/supervisors/browser-voice-command-browser.json';

for (const scenario of simWorldScenarios) test(scenario.id, async () => {
  expect(loadSimWorldPack('supervisors', SIM_WORLD_PACK_ROOT).scenarios.some(s => s.id === scenario.id)).toBe(true);
  expect(expectations.entries).toHaveProperty(`supervisors/${scenario.id}`);
  const universeRoot = mkdtempSync(join(tmpdir(), 'browser-voice-'));
  try {
    expect(await scenario.run({ world: 'supervisors', scenarioId: scenario.id, engine: 'legacy', seed: 1,
      universeRoot, random: () => 0, device: () => { throw new Error('no device'); },
      recorder: { event() {} } as unknown as SimWorldScenarioContext['recorder'],
    })).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});
