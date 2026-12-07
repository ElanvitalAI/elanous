import { expect, test } from 'bun:test';
import { simWorldScenarios } from './desktop-inline-review-cards.js';

test('DESKTOP-INLINE-REVIEW-CARDS renders the review in one conversation', async () => {
  const checks: string[] = [];
  const outcome = await simWorldScenarios[0]!.run({
    recorder: { event: (kind: string, data: { name: string }) => {
      if (kind === 'desktop.inline-review.check') checks.push(data.name);
    } },
  } as Parameters<typeof simWorldScenarios[number]['run']>[0]);
  expect(outcome).toEqual({ ok: true });
  expect(checks).toHaveLength(11);
});
