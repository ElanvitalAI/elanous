import { expect, test } from 'bun:test';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './win-doctor-row-tiers.js';

test('WIN-DOCTOR-ROW-TIERS observes failure and simulated new-shell recovery', async () => {
  const events: Array<{ name: string; data: any }> = [];
  const recorder = { event(name: string, data: any) { events.push({ name, data }); }, seam() {} } as unknown as SimWorldScenarioContext['recorder'];
  const scenario = simWorldScenarios[0]!;
  expect(await scenario.run({ world: 'desktop', scenarioId: scenario.id, engine: 'legacy', seed: 1, universeRoot: '', random: () => 0,
    device: () => { throw new Error('no device'); }, readProduct: () => { throw new Error('Unexpected product read'); }, recorder })).toEqual({ ok: true });
  const denied = events.find(event => event.name === 'doctor.windows.write-denied-reboot')?.data;
  expect(denied).toMatchObject({ writeAttempts: 1, failure: 'failed', manualCount: 0,
    readinessRg: { id: 'rg', status: 'fixable' }, restartModel: 'fresh-doctor-environment-snapshot', simulation: true });
  expect(denied.onboardingRg).toBeNull();
  const recheck = events.find(event => event.name === 'doctor.windows.winget-recheck')?.data;
  expect(recheck).toMatchObject({ failure: 'failed', pending: 'skipped', recheckInNewShell: true,
    newShellReinstalled: false, onboardingRg: null, manualCount: 0, simulation: true });
});
