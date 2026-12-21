import { expect, test } from 'bun:test';
import { simWorldScenarios } from './goal-scene-win-onboard-native-wsl-main-red-proof.js';
import type { SimWorldScenarioContext } from '../types.js';

test('supervisor proof exercises native-first no-ask through the actual setup entry point', async () => {
  const events: Array<{ name: string; data: any }> = [];
  const ctx = { recorder: { event: (name: string, data: unknown) => events.push({ name, data }) } } as unknown as SimWorldScenarioContext;
  expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  const noAsk = events.find(event => event.name === 'windows.wsl.add' && event.data.outcome === 'no-ask');
  expect(noAsk).toBeDefined();
  expect(noAsk!.data.modes).toEqual([]);
  expect(noAsk!.data.opened).toHaveLength(1);
  expect(events.some(event => event.name === 'windows.wsl.add' && event.data.outcome === 'later')).toBe(true);
});
