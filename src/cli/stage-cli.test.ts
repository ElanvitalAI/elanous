import { expect, test } from 'bun:test';
import { stageKey, renderStage, stageChecks } from './stage-cli';
import { createStage, type Talk } from '../stage/runner';
const talk: Talk = { title: 'Talk', minutes: 2, acts: [ // 출처: #53003
  { id: 'a', title: 'First', minutes: 1, line: 'Hello', live: 'live', backup: 'backup' }, // 출처: #53003
  { id: 'b', title: 'Second', minutes: 1, line: 'Bye', live: 'live', backup: 'backup' }, // 출처: #53003
] };
test('presenter keys and view', () => {
  let time = 0; const stage = createStage(talk, () => time);
  expect(renderStage(stage)).toContain('Act 1 of 2: First');
  stageKey(stage, 'right'); stageKey(stage, 'b');
  expect(renderStage(stage)).toContain('BACKUP: backup');
  stageKey(stage, 'left'); expect(stage.view().title).toBe('First');
  time = 1000; stageKey(stage, 'space'); time = 2000; stageKey(stage, 'right');
  expect(renderStage(stage)).toContain('End of talk'); expect(stageKey(stage, 'q')).toBe(false);
});
test('checks name failed parts', async () => {
  const text = await stageChecks(talk, { backup: async () => ({item:'',state:'not-ready'}), live: async () => ({item:'',state:'ready'}), network: async () => ({item:'',state:'not-measured'}), subscriptions: async () => [] });
  expect(text).toContain('First: backup: not-ready'); expect(text).toContain('Subscriptions: not-measured');
});
