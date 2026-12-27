import { expect, test } from 'bun:test';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './win-onboard-claude-desktop.js';

test('WIN-ONBOARD-CLAUDE-DESKTOP and WIN-ONBOARD-CLAUDE-DESKTOP-2 sim scenarios pass and redact secrets', async () => {
  const events: Array<{ name: string; data: unknown }> = [];
  const recorder = {
    event(name: string, data: unknown) {
      events.push({ name, data });
    },
  } as unknown as SimWorldScenarioContext['recorder'];

  for (const scenario of simWorldScenarios) {
    const res = await scenario.run({
      world: 'desktop',
      scenarioId: scenario.id,
      engine: 'legacy',
      seed: 1,
      universeRoot: '',
      random: () => 0,
      device: () => {
        throw new Error('Unexpected device access');
      },
      readProduct: () => { throw new Error('Unexpected product read'); },
      recorder,
    });
    expect(res).toEqual({ ok: true });
  }

  expect(events.map((e) => e.name)).toEqual([
    'onboarding.claude-desktop.doctor',
    'onboarding.claude-desktop.instructor-grant',
  ]);
  const serialized = JSON.stringify(events);
  expect(serialized).not.toContain('sk-ant-');
  expect(serialized).not.toContain('bearer-grant-secret');
  expect(serialized).not.toContain('secret-oauth-token');
});
