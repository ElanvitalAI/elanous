import { expect, test } from 'bun:test';
import { routeHint } from './desktop-home';

test('a missing explicit project never silently routes to another project', () => {
  expect(routeHint(
    [{ id: 'other', name: 'Other' }],
    [{ projectId: 'other', updatedAt: '2026-12-03T13:00:00Z' }],
    'removed', Date.parse('2026-12-03T14:00:00Z'), 86_400_000,
  )).toEqual({ projectId: null, label: 'Chat', reason: 'the selected project is unavailable — choose a destination' });
});

import { test as activeTest, expect as activeExpect } from 'bun:test';
activeTest('a folder opened after the newest conversation is the destination even with no conversation in it', () => {
  const projects = [{ id: 'a', name: 'invoice' }, { id: 'b', name: 'payroll' }];
  const sessions = [{ id: 's1', projectId: 'a', updatedAt: '2026-12-05T06:00:00Z' }];
  const now = Date.parse('2026-12-05T07:00:00Z');
  const day = 86_400_000;
  const opened = (iso: string) => ({ id: 'b', atMs: Date.parse(iso) });
  activeExpect(routeHint(projects, sessions, undefined, now, day, opened('2026-12-05T06:30:00Z'))).toEqual({ projectId: 'b', label: 'payroll', reason: 'you just opened this folder' });
  // a newer conversation elsewhere wins · a stale open does not stick · a pick always wins · an unknown project is ignored
  activeExpect(routeHint(projects, sessions, undefined, now, day, opened('2026-12-05T05:00:00Z')).projectId).toBe('a');
  activeExpect(routeHint(projects, [], undefined, now, 1000, opened('2026-12-05T06:30:00Z')).projectId).toBeNull();
  activeExpect(routeHint(projects, sessions, 'a', now, day, opened('2026-12-05T06:30:00Z')).projectId).toBe('a');
  activeExpect(routeHint(projects, [], undefined, now, day, { id: 'gone', atMs: now }).projectId).toBeNull();
});
