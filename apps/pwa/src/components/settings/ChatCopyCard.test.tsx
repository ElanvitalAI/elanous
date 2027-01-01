// The switch of the locked copy as a person sees it: not there while it is not open, the sentence before it goes on, plain lines when it cannot.
import { afterEach, expect, jest, test } from 'bun:test';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { DaemonContext } from '@/components/providers/DaemonProvider';
import { SETTINGS_KO } from '@/lib/words/settings';
import { CHAT_COPY_SENTENCE, CHAT_COPY_SENTENCE_KO } from '../../../../../src/cli/chat-copy-run';
import { ChatCopyCard } from './ChatCopyCard';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let tree: ReactTestRenderer | undefined;
afterEach(async () => { if (tree) await act(async () => tree!.unmount()); tree = undefined; });

async function mount(first: object, ...posts: object[]) {
  const asked: string[] = [];
  const client = { fetchJson: async (_path: string, init?: RequestInit) => { asked.push(init?.method ? `${init.method} ${String(init.body)}` : 'GET'); return init?.method ? posts.shift() : { ...first }; } };
  await act(async () => { tree = create(<DaemonContext.Provider value={{ client } as never}><ChatCopyCard /></DaemonContext.Provider>); });
  const words = () => JSON.stringify(tree!.toJSON()), press = async (word: string) => act(async () => { tree!.root.findAllByType('button').find((one) => JSON.stringify(one.props.children) === JSON.stringify(word))!.props.onClick(); });
  return { asked, words, press, flip: () => act(async () => { tree!.root.findByProps({ role: 'switch' }).props.onChange(); }) };
}

test('while the member server takes no copies the card is not there', async () => {
  const { words } = await mount({ available: false, on: false });
  expect(words()).toBe('null');
});

test('the switch first says who can read the chats; only «Turn on» sends', async () => {
  const { asked, words, press, flip } = await mount({ available: true, on: false }, { available: true, on: true, chats: 3, bytes: 2_097_152, usedBytes: 3_145_728, limitBytes: 1_073_741_824 }, { available: true, on: false });
  await flip();
  expect(words()).toContain(CHAT_COPY_SENTENCE);
  expect(words()).toContain('only counts, sizes and times');
  expect(SETTINGS_KO[CHAT_COPY_SENTENCE]).toBe(CHAT_COPY_SENTENCE_KO); // one sentence, on the page and in the command
  expect(asked).toEqual(['GET']);
  await press('Turn on');
  expect(asked).toEqual(['GET', 'POST {"on":true}']);
  expect(words()).toContain('3 chats copied · 2 MB · My space: 3 MB / 1 GB');
  await press('Delete the copies now');
  expect(asked.at(-1)).toBe('POST {"on":false}');
  expect(words()).toContain('Deleted. They no longer open.');
});

test('a refusal and a full space are plain lines', async () => {
  const off = await mount({ available: true, on: false }, { available: true, on: false, refused: 'no-vault' });
  await off.flip(); await off.press('Turn on');
  expect(off.words()).toContain('It may be empty.');
  await act(async () => tree!.unmount());
  const full = await mount({ available: true, on: true, chats: 1, bytes: 10, needBytes: 3_145_728 });
  expect(full.words()).toContain('Your space is full. 3 MB more is needed.');
});

test('switched off on another computer: this one says so, and an unfinished «off» says that nothing new is sent', async () => {
  const other = await mount({ available: true, on: false, offElsewhereAt: '2026-12-30T05:00:00.000Z' });
  expect(other.words()).toContain('You turned this off on another computer.');
  expect(tree!.root.findByProps({ role: 'switch' }).props.checked).toBe(false);
  await act(async () => tree!.unmount());
  const leaving = await mount({ available: true, on: true, chats: 1, bytes: 10, leaving: true });
  expect(leaving.words()).toContain('Nothing new is sent');
  expect(leaving.words()).toContain('being removed');
  expect(tree!.root.findByProps({ role: 'switch' }).props.checked).toBe(false);
  await act(async () => tree!.unmount());
  const signedOut = await mount({ available: true, on: true, chats: 3, ofThisComputer: true, leaving: true, closed: 401 });
  expect(signedOut.words()).toContain('Switched off here');
  expect(signedOut.words()).toContain('3 chats copied from this computer. How many are at the server is not known now.');
  await act(async () => tree!.unmount());
  const twoVaults = await mount({ available: true, on: true, chats: 1, bytes: 10, otherVault: 2 });
  expect(twoVaults.words()).toContain('2 more chats are locked with another vault');
});

test('while the copies are being taken away the card looks again by itself, and the line goes when the server is empty', async () => {
  jest.useFakeTimers();
  try {
    const first = { available: true, on: true, chats: 1, bytes: 10, leaving: true } as Record<string, unknown>, card = await mount(first);
    expect(card.words()).toContain('being removed');
    await act(async () => { jest.advanceTimersByTime(15_000); });
    expect(card.asked.length).toBe(2);
    expect(card.words()).toContain('being removed'); // the same answer: it looks once more later
    first.leaving = undefined; first.on = false;
    await act(async () => { jest.advanceTimersByTime(15_000); });
    expect(card.words()).not.toContain('being removed');
    expect(card.words()).toContain('Deleted. They no longer open.');
    await act(async () => { jest.advanceTimersByTime(60_000); });
    expect(card.asked.length).toBe(3); // and then no more
  } finally { jest.useRealTimers(); }
});
