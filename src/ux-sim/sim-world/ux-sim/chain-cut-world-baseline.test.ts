import { expect, test } from 'bun:test';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './chain-cut-world-baseline.js';

test('baseline scene proves both SCC edges using the real graph CLI', async () => {
  const events: Array<{ file: unknown; edge: unknown }> = [];
  const ctx = { recorder: { event: (_name: string, data: { file: unknown; edge: unknown }) => events.push(data) } } as unknown as SimWorldScenarioContext;
  expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  expect(events).toHaveLength(2);
  expect(events[0]!.edge).toContain('src/ux-sim/world.ts → src/ux-sim/real-target-sandbox.ts');
  expect(events[1]!.edge).toContain('src/ux-sim/real-target-sandbox.ts → src/ux-sim/world.ts');
}, 60000);
