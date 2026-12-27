import { expect, test } from 'bun:test';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './win-doctor-fix-row-isolation.js';

test('WIN-DOCTOR-FIX-ROW-ISOLATION scene passes through the real --fix loop', async () => {
  const events: string[] = [];
  const recorder = { event(name: string) { events.push(name); } } as unknown as SimWorldScenarioContext['recorder'];
  for (const scenario of simWorldScenarios) {
    const res = await scenario.run({
      world: 'desktop', scenarioId: scenario.id, engine: 'legacy', seed: 1, universeRoot: '',
      random: () => 0, device: () => { throw new Error('no device'); }, readProduct: () => { throw new Error('Unexpected product read'); }, recorder,
    });
    expect(res).toEqual({ ok: true });
  }
  expect(events).toEqual(['doctor.fix.row-isolated', 'doctor.fix.staging-warning', 'doctor.fix.staging-untouched', 'doctor.fix.active-worker-preserved', 'doctor.fix.download-warning', 'doctor.fix.cli-rc-text']);
});
