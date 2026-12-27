import { expect, test } from 'bun:test';
import type { SimWorldScenarioContext } from '../types.js';
import { createDesktopScenarioContext } from './sim-scenario-context.js';
import { simWorldScenarios } from './win-self-update-prev-cleanup.js';

test('WIN-SELF-UPDATE-PREV-CLEANUP exercises real relink and locked backup', async () => {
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
  expect(events).toEqual(['relink.cleaned', 'relink.locked']);
});
