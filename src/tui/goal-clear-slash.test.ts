import { expect, test } from 'bun:test';
import { handleGoalClearSlash } from './goal-clear-slash.js';

test('clear dispatches the dropped autopilot goal and refreshes once', () => {
  const calls: unknown[] = [], lines: string[] = [];
  handleGoalClearSlash(['clear'], lines, { passive: false }, { set: (input, source) => { calls.push([input, source]); return { text: 'cleared' }; } }, () => calls.push('refresh'));
  expect(calls).toEqual([[{ goalDone: true, kind: 'autopilot', outcome: 'dropped', reason: 'cleared by user' }, 'slash'], 'refresh']);
  expect(lines).toEqual(['cleared']);
});

test('invalid usage, passive tab, and absent controller cannot clear', () => {
  const calls: unknown[] = [], lines: string[] = [];
  const pilot = { set: () => { calls.push('set'); return { text: 'bad' }; } };
  const refresh = () => calls.push('refresh');
  handleGoalClearSlash(['clear', 'extra'], lines, { passive: false }, pilot, refresh);
  handleGoalClearSlash(['clear'], lines, { passive: true, banner: 'duplicate' }, pilot, refresh);
  handleGoalClearSlash(['clear'], lines, { passive: false }, null, refresh);
  expect(calls).toEqual([]);
  expect(lines).toEqual(['usage: /goal clear', '🎯 goal unavailable in a passive tab — duplicate', '🎯 goal controller not ready']);
});
