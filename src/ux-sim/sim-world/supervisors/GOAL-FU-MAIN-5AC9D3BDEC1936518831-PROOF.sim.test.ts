import { expect, test } from 'bun:test';
import { simWorldScenarios } from './GOAL-FU-MAIN-5AC9D3BDEC1936518831-PROOF.js';
import type { SimWorldScenarioContext } from '../types.js';

test('proof executes the actual focused test and records its output and checkout', async () => {
  const events: { name: string; payload: Record<string, unknown> }[] = [];
  const ctx = { recorder: { event: (name: string, payload: Record<string, unknown>) => events.push({ name, payload }) } } as unknown as SimWorldScenarioContext;
  expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  expect(events).toHaveLength(2);
  expect(events[0]!.name).toBe('spot-implement-role.baseline');
  expect(events[1]!.name).toBe('spot-implement-role.regression');
  expect(events[1]!.payload.revision).toMatch(/^[0-9a-f]{40}$/);
  expect(events[1]!.payload.output).toContain('6 pass');
  expect(events[1]!.payload.output).toContain('0 fail');
}, 60_000);
