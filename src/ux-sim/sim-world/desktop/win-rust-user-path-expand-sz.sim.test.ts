import { expect, test } from 'bun:test';
import type { SimWorldScenarioContext } from '../types.js';
import { createDesktopScenarioContext } from './sim-scenario-context.js';
import { simWorldScenarios } from './win-rust-user-path-expand-sz.js';

test('WIN-RUST-USER-PATH-EXPAND-SZ scene passes through the real doctor entry', async () => {
  const events: string[] = [];
  const recorder = { event(name: string) { events.push(name); } } as unknown as SimWorldScenarioContext['recorder'];
  for (const scenario of simWorldScenarios) {
    const res = await scenario.run(createDesktopScenarioContext(
      scenario.id,
      recorder,
      () => { throw new Error('Unexpected product read'); },
    ));
    expect(res).toEqual({ ok: true });
  }
  expect(events).toEqual(['rust.user-path.add', 'rust.user-path.edges']);
});
