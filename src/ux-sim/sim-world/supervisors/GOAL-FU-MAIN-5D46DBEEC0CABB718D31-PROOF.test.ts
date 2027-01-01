import { expect, test } from 'bun:test';
import { simWorldScenarios as scenarios } from './GOAL-FU-MAIN-5D46DBEEC0CABB718D31-PROOF.js';
import type { SimWorldScenarioContext } from '../types.js';

test('recorded main is red and repaired S6 is green in an isolated clone', () => {
  const events: Array<{ name: string; value: unknown }> = [];
  const ctx = { recorder: { event: (name: string, value: unknown) => events.push({ name, value }) } } as unknown as SimWorldScenarioContext;
  return scenarios[0]!.run(ctx).then((outcome) => {
    const simWorldScenarios = [{ run: (_ctx: SimWorldScenarioContext) => outcome }];
  expect(simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  expect(events).toHaveLength(1);
  expect(events[0]!.name).toBe('salvage.recovery-proof');
  });
}, 120_000);
