import { expect, test } from 'bun:test';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './win-onboard-user-path-expand-sz.js';

test('WIN-USER-PATH-ONE-DOOR and WIN-ONBOARD-USER-PATH-EXPAND-SZ scenes pass through the real entries', async () => {
  const events: string[] = [];
  const recorder = { event(name: string) { events.push(name); } } as unknown as SimWorldScenarioContext['recorder'];
  for (const scenario of simWorldScenarios) {
    const res = await scenario.run({
      world: 'desktop',
      scenarioId: scenario.id,
      engine: 'legacy',
      seed: 1,
      universeRoot: '',
      random: () => 0,
      device: () => { throw new Error('no device'); },
      readProduct: () => { throw new Error('Unexpected product read'); },
      recorder,
    });
    expect(res).toEqual({ ok: true });
  }
  expect(events).toEqual(['user-path.one-door', 'onboard.user-path']);
}, 60_000);
