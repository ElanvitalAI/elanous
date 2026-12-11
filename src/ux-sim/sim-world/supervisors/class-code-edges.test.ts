import { expect, test } from 'bun:test';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './class-code-edges.js';

test('CLASS-CODE-EDGES: every instructor-code edge through the real relay and the desktop/CLI client calls', async () => {
  const events: string[] = [];
  const ctx = { recorder: { event: (kind: string) => events.push(kind) } } as unknown as SimWorldScenarioContext;
  expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  expect(events).toEqual(['bare-typo-link', 'seats-full-same-device', 'spent-seat-again', 'released-seat-reused', 'relay-down-offline', 'instructor-withdraws', 'class-day-ends', 'cli-prompt-and-ended']);
}, 60000);
