import { expect, test } from 'bun:test';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './win-onboard-doctor-rows.js';

// WIN-ONBOARD-DOCTOR-ROWS-2 asks for the WSL install line via `doctor --onboarding --wsl` — since #46894 a bare `doctor --wsl` is the
// native→WSL switch, so the scene went RED on main until it named the onboarding view.
test('WIN-ONBOARD-DOCTOR-ROWS scenes pass through the real doctor entry', async () => {
  const events: string[] = [];
  const recorder = { event(name: string) { events.push(name); } } as unknown as SimWorldScenarioContext['recorder'];
  for (const scenario of simWorldScenarios) {
    const res = await scenario.run({ world: 'desktop', scenarioId: scenario.id, engine: 'legacy', seed: 1, universeRoot: '', random: () => 0,
      device: () => { throw new Error('no device'); }, readProduct: () => { throw new Error('Unexpected product read'); }, recorder });
    expect(res).toEqual({ ok: true });
  }
  expect(events).toEqual(['onboarding.doctor.rows', 'onboarding.doctor.fix']);
});
