import { expect, test } from 'bun:test';
import { simWorldScenarios } from './hot-file-split-browser-pane.js';

test('hot-split receipt measures lower browser pane overlap after seven synthetic days', async () => {
  const events: unknown[] = [];
  const recorder = {
    event: (category: string, data: unknown) => events.push({ category, data }),
  };
  const outcome = await simWorldScenarios[0]!.run({ recorder });
  expect(outcome).toEqual({ ok: true });
  expect(events).toContainEqual({
    category: 'feature-overlap.hot-split',
    data: expect.objectContaining({
      event: 'measured',
      synthetic: true,
      at: '2026-12-14T12:00:00.000Z',
      cell: 'HOT-FILE-SPLIT-BROWSER-PANE-A7FF45',
      before: 9.04,
      after: 3.87,
      decreased: true,
    }),
  });
});
