import { expect, test } from 'bun:test';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './BROWSER-VAULT-CLI-LAUNCH.js';

test('BROWSER-VAULT-CLI-LAUNCH: the installed CLI is started by a path Node accepts', async () => {
  const recorder = { event() {} } as unknown as SimWorldScenarioContext['recorder'];
  for (const scenario of simWorldScenarios) {
    expect(await scenario.run({ world: 'desktop', scenarioId: scenario.id, engine: 'legacy', seed: 1, universeRoot: '', random: () => 0,
      device: () => { throw new Error('no device'); }, recorder })).toEqual({ ok: true });
  }
});
