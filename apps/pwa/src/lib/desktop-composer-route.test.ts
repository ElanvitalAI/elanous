import { expect, test } from 'bun:test';
import { routeHint } from './desktop-home';

test('a missing explicit project never silently routes to another project', () => {
  expect(routeHint(
    [{ id: 'other', name: 'Other' }],
    [{ projectId: 'other', updatedAt: '2026-12-03T13:00:00Z' }],
    'removed', Date.parse('2026-12-03T14:00:00Z'), 86_400_000,
  )).toEqual({ projectId: null, label: 'Chat', reason: 'the selected project is unavailable — choose a destination' });
});
