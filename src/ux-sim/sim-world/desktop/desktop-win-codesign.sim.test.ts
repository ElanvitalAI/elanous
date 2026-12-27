import { resolve } from 'node:path';
import { productReader } from '../product-files.js';
import { expect, test } from 'bun:test';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './desktop-win-codesign.js';

test('records synthetic signed installer and SmartScreen observations', async () => {
  const events: unknown[] = [];
  const recorder = {
    event(name: string, data: unknown) { events.push({ name, data }); },
  } as SimWorldScenarioContext['recorder'];
  expect(await simWorldScenarios[0]!.run({
    world: 'desktop', scenarioId: 'DESKTOP-WIN-CODESIGN', engine: 'legacy', seed: 1,
    universeRoot: '', random: () => 0, device: () => { throw new Error('Unexpected device access'); }, readProduct: productReader(resolve(import.meta.dir, "../../../.."), recorder, new Set()), recorder,
  })).toEqual({ ok: true });
  expect(events).toHaveLength(5);
  expect(events[0]).toMatchObject({
    name: 'windows.codesign.synthetic-evidence',
    data: { synthetic: true, observation: { freshPc: true, warnings: 0 }, verdict: { ok: true } },
  });
  for (const event of events.slice(1)) expect(event).toMatchObject({ data: { verdict: { ok: false } } });
});
