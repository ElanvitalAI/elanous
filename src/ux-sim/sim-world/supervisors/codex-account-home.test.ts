import { expect, test } from 'bun:test';
import { simWorldScenarios } from './codex-account-home.js';
import type { SimWorldScenarioContext } from '../types.js';
import baseline from '../../worlds/expect/supervisors/codex-credit-burn.json';
for (const scene of simWorldScenarios) test(scene.id, async () => {
  expect((baseline.entries as Record<string, { expect: string }>)[`supervisors/${scene.id}`]?.expect).toBe('green');
  const events: unknown[] = [];
  const result = await scene.run({ recorder: { event: (...args: unknown[]) => events.push(args) } } as unknown as SimWorldScenarioContext);
  expect(result).toMatchObject({ ok: true });
  expect(events.length).toBeGreaterThan(0);
});
