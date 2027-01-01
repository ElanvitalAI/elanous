import { expect, test } from 'bun:test';
import { CHAT_QUEUE_LIMIT, clearChatQueue, dequeueChat, enqueueChat, holdChats, nextChats, removeChat } from './chat-queue';

test('FIFO insert and take, remove one and clear all without mutating prior queue', () => {
  const first = enqueueChat([], { id: 1, text: ' first ' }).queue;
  const both = enqueueChat(first, { id: 2, text: 'second' }).queue;
  expect(first).toEqual([{ id: 1, text: 'first' }]);
  expect(dequeueChat(both)).toEqual({ entry: { id: 1, text: 'first' }, queue: [{ id: 2, text: 'second' }] });
  expect(removeChat(both, 1)).toEqual([{ id: 2, text: 'second' }]);
  expect(clearChatQueue()).toEqual([]);
  expect(dequeueChat([])).toEqual({ entry: undefined, queue: [] });
});

test('blank text is not enqueued and sixth entry is rejected with capacity message', () => {
  let queue = enqueueChat([], { id: 0, text: ' \n ' }).queue;
  expect(queue).toEqual([]);
  for (let id = 1; id <= CHAT_QUEUE_LIMIT; id++) queue = enqueueChat(queue, { id, text: `line ${id}` }).queue;
  expect(queue).toHaveLength(5);
  expect(enqueueChat(queue, { id: 6, text: 'six' })).toEqual({ queue, error: '줄이 찼습니다' });
});

test('a line that waits keeps the time at which the person sent it', () => {
  const { queue } = enqueueChat([], { id: 1, text: 'one', typedAt: 7 });
  expect(dequeueChat(queue).entry).toEqual({ id: 1, text: 'one', typedAt: 7 });
});

test('after Stop nothing of the queue goes by itself; a later line goes first and the held ones do not use up its places', () => {
  const lines = Array.from({ length: CHAT_QUEUE_LIMIT }, (_, id) => ({ id, text: `line ${id}` }));
  const held = holdChats([...lines, { id: 80, text: 'the service has it', heldId: 'x' }]);
  expect([held.map((entry) => entry.id), nextChats(held), dequeueChat(held)]).toEqual([lines.map((line) => line.id), [], { entry: undefined, queue: held }]);
  const { queue } = enqueueChat(held, { id: 90, text: 'new' });
  expect(dequeueChat(queue)).toEqual({ entry: { id: 90, text: 'new' }, queue: held });
});
