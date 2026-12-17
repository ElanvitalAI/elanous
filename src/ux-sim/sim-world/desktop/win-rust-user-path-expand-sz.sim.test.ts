import { expect, test } from 'bun:test';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './win-rust-user-path-expand-sz.js';

test('WIN-RUST-USER-PATH-EXPAND-SZ scene passes through the real doctor entry', async () => {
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
      recorder,
    });
    expect(res).toEqual({ ok: true });
  }
  expect(events).toEqual(['rust.user-path.add', 'rust.user-path.edges']);
});
