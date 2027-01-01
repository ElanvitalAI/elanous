import { expect, test } from 'bun:test';
import { handOverHeld, heldOfFrame } from './chat-held';

test('the page hands over what it holds, the same ids each time; a line whose time nobody wrote down does not get one', async () => {
  const asked: { messages: { id: string }[] }[] = [];
  const line = { send: async (_method: string, params: unknown) => { asked.push(params as typeof asked[number]); return { held: [] }; } };
  const queue = [{ id: 1, text: 'one', held: true, typedAt: 7 }, { id: 2, text: 'two', held: true }, { id: 3, text: 'goes by itself' }];
  const first = await handOverHeld(line, 's', queue);
  await handOverHeld(line, 's', queue);
  expect(asked[0]!.messages).toEqual([{ id: 'page-7-1', text: 'one', typed: { at: 7, sent: expect.any(Number) } }, { id: 'page-0-2', text: 'two' }] as never);
  expect([first!.taken, asked[1]!.messages.map((m) => m.id)]).toEqual([['page-7-1', 'page-0-2'], ['page-7-1', 'page-0-2']]);
  expect(await handOverHeld(line, 's', [queue[2]!])).toBeNull();
  // A service from before this list answers something else: the page keeps its messages.
  expect(await handOverHeld({ send: async () => ({}) }, 's', queue)).toBeNull();
});

test('only a word about this conversation changes its list', () => {
  const frame = (sessionId: string, phase: string) => ({ params: { sessionId, update: { _meta: { elanousTurn: { phase, held: [{ id: 'a', text: 'one', at: 1 }] } } } } });
  expect([heldOfFrame(frame('s', 'held'), 's')?.length, heldOfFrame(frame('t', 'held'), 's'), heldOfFrame(frame('s', 'started'), 's')]).toEqual([1, null, null]);
});
