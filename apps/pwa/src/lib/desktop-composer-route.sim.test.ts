import { expect, test } from 'bun:test';
import { routeHint } from './desktop-home';

test('scene: removed selected project does not redirect to a different recent project', () => {
  const projects = [{ id: 'website', name: 'Website' }];
  const sessions = [{ projectId: 'website', updatedAt: '2026-12-03T13:00:00Z' }];
  const now = Date.parse('2026-12-03T14:00:00Z');
  expect(routeHint(projects, sessions, 'removed', now, 86_400_000)).toEqual({
    projectId: null, label: 'Chat', reason: 'the selected project is unavailable — choose a destination',
  });
  expect(routeHint(projects, sessions, 'website', now, 86_400_000)).toEqual({
    projectId: 'website', label: 'Website', reason: 'you picked this project',
  });
});
