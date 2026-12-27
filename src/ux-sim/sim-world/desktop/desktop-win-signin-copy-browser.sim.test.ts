import { expect, test } from 'bun:test';
import type { SimWorldScenarioContext } from '../types.js';
import { productReader } from '../product-files.js';
import { simWorldScenarios } from './desktop-win-signin-copy-browser.js';

test('First-run sign-in browser copy scenario runs setup.html with FirstRunSetup on win32 and darwin', async () => {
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
      readProduct: productReader(process.cwd(), recorder, new Set()),
    });
    expect(res).toEqual({ ok: true });
  }
  expect(events).toEqual(['signin.copy.browser']);
});
