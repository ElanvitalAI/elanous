import { afterEach, expect, test } from 'bun:test';
import { useRef } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import type { ReadPlace } from '../../../../src/maturity/read-place';
import { createStickState } from './chat-autoscroll';
import { ListCovers, useReadPlace, type Reading, type SaidMessage } from './use-read-place';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let tree: ReactTestRenderer | undefined;
afterEach(async () => { if (tree) await act(async () => tree!.unmount()); tree = undefined; });

const VIEW = 300, ROW = 100;
const talk = (count: number): SaidMessage[] => Array.from({ length: count }, (_, n) => ({ id: `m${n}`, role: n % 2 ? 'assistant' : 'user', text: `words ${n}` }));
/** A list whose messages are all 100 px high, in a view of 300 px. */
function list() {
  const kept: Array<[string, ReadPlace, boolean]> = [];
  let rows = 0, top = 0, mark: number | null = null;
  const root = {
    get scrollTop() { return top; }, set scrollTop(to: number) { top = Math.max(0, Math.min(to, rows * ROW - VIEW)); }, clientHeight: VIEW, get scrollHeight() { return rows * ROW; }, addEventListener() {}, removeEventListener() {}, firstElementChild: null,
    getBoundingClientRect: () => ({ top: 0, bottom: VIEW, height: VIEW }),
    querySelectorAll: () => Array.from({ length: rows }, (_, n) => ({ dataset: { elanousSaid: String(n) }, getBoundingClientRect: () => ({ top: n * ROW - root.scrollTop, bottom: (n + 1) * ROW - root.scrollTop, height: ROW }) })),
  };
  const around = { querySelector: () => root, addEventListener() {}, removeEventListener() {} };
  const reading = (chat: string, ready: boolean, place: ReadPlace | null = null): Reading => ({ ready, place, keep: (at, leaving) => { kept.push([chat, at, leaving]); } });
  function List({ of, messages, pending = false }: { of: Reading; messages: SaidMessage[]; pending?: boolean }) {
    rows = messages.length;
    mark = useReadPlace({ reading: of, messages, pending, frame: useRef(around as never), stick: useRef(createStickState()), moved: () => {} });
    return null;
  }
  const show = (of: Reading, messages: SaidMessage[], pending = false, covered = false) => act(async () => { const it = <ListCovers.Provider value={covered}><List of={of} messages={messages} pending={pending} /></ListCovers.Provider>; if (tree) tree.update(it); else tree = create(it); });
  return { kept, root, reading, show, mark: () => mark };
}
const leave = async () => { await act(async () => tree!.unmount()); tree = undefined; };

test('what was left in one chat opens again in the middle of the same message', async () => {
  const at = list(), messages = talk(20);
  await at.show(at.reading('a', false), []); await at.show(at.reading('a', true), messages);
  at.root.scrollTop = 740; await leave();
  expect(at.kept).toHaveLength(1);
  const [chat, place, leaving] = at.kept[0]!;
  expect([chat, place.last.n, place.at?.n, leaving]).toEqual(['a', 19, 7, true]);
  at.root.scrollTop = 0; await at.show(at.reading('a', true, place), messages);
  expect(Math.round(at.root.scrollTop)).toBe(740); expect(at.mark()).toBeNull();
  await leave();
  await at.show(at.reading('a', true, place), talk(23));
  expect(at.mark()).toBe(20);
});

test('while the next chat is opening, this chat keeps its place under its own name', async () => {
  const at = list(), messages = talk(20);
  await at.show(at.reading('a', true), messages); at.root.scrollTop = 300;
  await at.show(at.reading('b', false), messages); await leave();
  expect(at.kept.map(([chat]) => chat)).toEqual(['a']);
});

test('a message that comes while the person reads moves nothing and gets no mark', async () => {
  const at = list();
  await at.show(at.reading('a', true), talk(20)); at.root.scrollTop = 300;
  await at.show(at.reading('a', true), talk(21), true); await at.show(at.reading('a', true), talk(22));
  expect([at.root.scrollTop, at.mark()]).toEqual([300, null]);
});

test('a chat under the list is not looked at: it writes no place of its own, whatever happens to the page', async () => {
  // The app opens in the list, over a chat; another one is chosen there: the list goes a moment before this chat does.
  const at = list(), messages = talk(20);
  await at.show(at.reading('a', false), [], false, true); await at.show(at.reading('a', true), messages, false, true);
  await at.show(at.reading('b', false), messages); await leave();
  expect(at.kept).toEqual([]);
  // Read, then the list is opened: written once, with the last step of the wheel; closing the app in the list writes no more. Back in the chat it counts again.
  await at.show(at.reading('a', true), messages); at.root.scrollTop = 740;
  await at.show(at.reading('a', true), messages, false, true);
  expect(at.kept.map(([chat, place]) => [chat, place.at?.n])).toEqual([['a', 7]]);
  await leave(); expect(at.kept).toHaveLength(1);
  await at.show(at.reading('a', true), messages, false, true); await at.show(at.reading('a', true), messages);
  expect(at.kept).toHaveLength(2);
});
