import { expect, test } from 'bun:test';
import { tmpdir } from 'node:os';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GOAL-M5-GROK-BRAIN-CAPSULE-PAYER-PROOF.js';

test('M5: Grok capsule runs and the live payer excludes 70%+, recovering after reset', async () => {
  const events: unknown[] = [];
  const ctx = { universeRoot: tmpdir(), recorder: { event(_kind: string, data: unknown) { events.push(data); } } };
  expect(await simWorldScenarios[0]!.run(ctx as unknown as SimWorldScenarioContext)).toEqual({ ok: true });
  expect(events).toEqual([{ events: ['ping:grok', 'boot:test-fake-llm', 'boot:grok', 'agent:grok', 'verdict:PASS', 'agent:openai', 'verdict:FAIL'] }]);
}, 90_000);
