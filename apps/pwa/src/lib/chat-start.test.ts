import { expect, test } from 'bun:test';
import { isChatStart, lastChat } from './chat-start';
import { noteChatLeft, wasAway } from './chat-first-view';
import { chooseForNextPage } from './daemon-session';

const box = () => { const kept = new Map<string, string>(); return { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => { kept.set(key, value); } }; };
const at = (search: string, pathname = '/app/chat/', hash = '') => ({ search, pathname, hash });

test('only the plain chat page is a start; whatever the address asks for wins', () => {
  for (const plain of ['', '?mode=chat', '?embed=desktop&list=1', '?theme=dark']) expect(isChatStart(at(plain), box())).toBe(true);
  for (const asked of ['?session=a', '?project=p', '?new-chat=', '?share=1', '?embed=desktop&session=a']) expect(isChatStart(at(asked), box())).toBe(false);
  expect(isChatStart(at('', '/app/settings/'), box())).toBe(false);
  expect(isChatStart(at('', '/app/chat', '#connect=x'), box())).toBe(false);
});

test('a page that is loaded again, or entered from another page, is no start', () => {
  const same = box();
  expect(isChatStart(at(''), same)).toBe(true); expect(isChatStart(at(''), same)).toBe(false);
  const other = box();
  expect(isChatStart(at('', '/app/settings/'), other)).toBe(false); expect(isChatStart(at(''), other)).toBe(false);
});

test('a page the phone ended is a start again after longer than one thought; a chat chosen meanwhile elsewhere in the app is not asked over', () => {
  const tab = box(), device = box(), now = 1_000 * 60_000;
  expect(isChatStart(at('?embed=desktop&list=1'), tab)).toBe(true);
  noteChatLeft(device, false, now);
  expect(isChatStart(at('?embed=desktop'), tab, wasAway(device, now + 2 * 60_000))).toBe(false);
  expect(isChatStart(at('?embed=desktop'), tab, wasAway(device, now + 20 * 60_000))).toBe(true);
  expect(isChatStart(at('?embed=desktop&session=a'), tab, wasAway(device, now + 20 * 60_000))).toBe(false);
  chooseForNextPage(device, 'elanous.daemon.sessionId', 'b');
  expect(isChatStart(at(''), tab, wasAway(device, now + 20 * 60_000))).toBe(false);
});

test('the last chat, none, or no answer', async () => {
  const says = (body: unknown, status = 200) => async () => Response.json(body, { status });
  expect(await lastChat(says({ ok: true, last: 'a' }))).toBe('a');
  expect(await lastChat(says({ ok: true, last: null }))).toBeNull();
  // An older computer answers with its list; a guest gets no answer at all.
  expect(await lastChat(says({ ok: true, sessions: [] }))).toBeUndefined();
  expect(await lastChat(says({ error: 'unauthorized' }, 401))).toBeUndefined();
  expect(await lastChat(() => new Promise(() => {}))).toBeUndefined();
});
