import { expect, test } from 'bun:test';
import type { SimWorldScenarioContext } from '../types.js';
import { createDesktopScenarioContext } from './sim-scenario-context.js';
import { simWorldScenarios } from './win-shell-adapter-repair.js';

test('desktop/WIN-SHELL-ADAPTER-REPAIR exercises the webterm entry', async () => {
  const events: string[] = [];
  const recorder = { event(name: string) { events.push(name); } } as unknown as SimWorldScenarioContext['recorder'];
  const result = await simWorldScenarios[0]!.run(createDesktopScenarioContext(
    'WIN-SHELL-ADAPTER-REPAIR',
    recorder,
    () => { throw new Error('Unexpected product read'); },
  ));
  expect(result).toEqual({ ok: true });
  expect(events).toEqual(['shell.adapter.repair']);
});
