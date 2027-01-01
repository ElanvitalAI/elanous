import { expect, test } from 'bun:test';
import { simWorldScenarios } from './FU-MAIN-4D432867025598041DB2-REST-OPEN.js';
import type { SimWorldScenarioContext } from '../types.js';

test('isolated HOME proof runs the resident dispatcher and existing desktop scenes', async () => {
  const events: unknown[] = [];
  const ctx = { recorder: { event: (_name: string, data: unknown) => events.push(data) } } as unknown as SimWorldScenarioContext;
  expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  expect(events).toEqual([{ phases: ['absent', 'existing'], desktopScenes: 'passed' }]);
});
