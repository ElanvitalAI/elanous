import { expect, test } from 'bun:test';
import { takeMessage, takenMessage } from './taken-messages.js';

test('a taken message is known on both roads until it fails, and only in its own conversation', async () => {
  const one = takeMessage('chat', 'id', 'stream');
  expect([takenMessage('chat', 'id'), takenMessage('chat', 'id', 'line'), takenMessage('other', 'id')]).toEqual([one, undefined, undefined]);
  const end = { event: 'turn-end' as const, data: { text: 'ok' } };
  one.settle(end); one.settle(null);
  expect([await one.end, takenMessage('chat', 'id')]).toEqual([end, one]);
  takeMessage('chat', 'id 2', 'line').settle(null, true);
  expect(takenMessage('chat', 'id 2')).toBeUndefined();
});

test('only the newest ones are kept', () => {
  takeMessage('many', 'old', 'line');
  for (let n = 0; n < 500; n++) takeMessage('many', `m${n}`, 'line');
  expect([takenMessage('many', 'old'), takenMessage('many', 'm499')?.road]).toEqual([undefined, 'line']);
});
