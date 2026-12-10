import { expect, test } from 'bun:test';
import { renderLoopViewTabs } from './space-tabs-view.js';

test('hidden loop-view tabs do not render while the visible tab updates', () => {
  const calls = new Map<string, number>();
  const tab = (id: string, visible: boolean) => ({
    id,
    visible,
    render() { calls.set(id, (calls.get(id) ?? 0) + 1); },
  });
  const result = renderLoopViewTabs([
    tab('hidden-a', false),
    tab('visible', true),
    tab('hidden-b', false),
  ]);
  expect(result).toEqual({ visible: ['visible'], hidden: ['hidden-a', 'hidden-b'] });
  expect(calls.get('hidden-a') ?? 0).toBe(0);
  expect(calls.get('hidden-b') ?? 0).toBe(0);
  expect(calls.get('visible')).toBe(1);
});
