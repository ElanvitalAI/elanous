import { expect, test } from 'bun:test';
import { resolve } from 'node:path';
import { productReader } from '../product-files.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './win-pty-elangram-live.js';

for (const scenario of simWorldScenarios) {
  test(scenario.id, async () => {
    const events: string[] = [];
    const recorder = { event(name: string) { events.push(name); } } as unknown as SimWorldScenarioContext['recorder'];
    expect(await scenario.run({ world: 'desktop', scenarioId: scenario.id, engine: 'legacy',
      seed: 1, universeRoot: process.cwd(), random: () => 0, recorder,
      readProduct: productReader(resolve(import.meta.dir, '../../../..'), recorder, new Set()),
      device: () => { throw new Error('no device'); } })).toEqual({ ok: true });
    expect(events).toContain('win.pty.rows');
  });
}
