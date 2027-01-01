// CHATS-HQ-CHATS-IN-MAC-LIST — the group of the other computer as a person sees it, and what the menu beside an open chat does.
import { afterEach, expect, test } from 'bun:test';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { OTHER_CHATS_EVENT, OTHER_WHYS, type OtherComputer } from '../../../../../src/maturity/other-computer-chats';
import { OtherComputersChats } from './OtherComputersChats';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const saved = ['window', 'document', 'localStorage', 'navigator'].map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
let tree: ReactTestRenderer | undefined;
afterEach(async () => {
  if (tree) await act(async () => tree!.unmount());
  tree = undefined;
  for (const [key, was] of saved) if (was) Object.defineProperty(globalThis, key, was); else delete (globalThis as Record<string, unknown>)[key];
});

const at = (minutes: number): string => new Date(Date.now() - minutes * 60_000).toISOString();
const chats = [3, 1, 2, 5, 4, 6, 7].map((n) => ({ id: `c${n}`, title: `대화 ${n}`, createdAt: at(n), updatedAt: at(n), working: n === 6 }));

async function mount() {
  const asked: string[] = [], words = new Map([['elanous.language', 'ko']]);
  const define = (key: string, value: unknown) => Object.defineProperty(globalThis, key, { configurable: true, value });
  define('localStorage', { getItem: (key: string) => words.get(key) ?? null, setItem: () => {}, removeItem: () => {} });
  define('navigator', { userAgent: 'Elanous Electron/39.2.0', platform: 'MacIntel', language: 'ko-KR', languages: ['ko-KR'] });
  define('window', Object.assign(new EventTarget(), { localStorage: globalThis.localStorage, open: (url: string) => { asked.push(url); } }));
  define('document', { querySelector: () => ({ getBoundingClientRect: () => ({ right: 248 }) }) });
  await act(async () => { tree = create(<OtherComputersChats query="" inMenu />); });
  const tell = (news: OtherComputer | null) => act(async () => { window.dispatchEvent(Object.assign(new Event(OTHER_CHATS_EVENT), { detail: news })); });
  const rows = () => tree!.root.findAll((node) => node.type === 'button' && node.props['data-elanous-other-chat']);
  return { asked, tell, rows, text: () => JSON.stringify(tree!.toJSON()) };
}
const on: OtherComputer = { kind: 'company', state: 'on', seenAt: Date.now(), chats, open: null };

test('nothing shows until the window names another computer; then its chats, the one being answered first, five of them', async () => {
  const { asked, tell, rows, text } = await mount();
  expect(asked).toEqual(['elanous://hq-chats/status']);
  expect(tree!.toJSON()).toBeNull();
  await tell(on);
  expect(rows().map((row) => row.props['data-elanous-other-chat'])).toEqual(['c6', 'c1', 'c2', 'c3', 'c4']);
  for (const word of ['본부', '작업 중', '대화 2개 더', '이 컴퓨터']) expect(text()).toContain(word);
  await act(async () => rows()[1]!.props.onClick());
  expect(asked.at(-1)).toBe('elanous://hq-chats/open?id=c1&left=248');
  await tell({ ...on, open: 'c1' });
  expect(rows()[1]!.props['aria-current']).toBe('page');
  await tell(null);
  expect(tree!.toJSON()).toBeNull();
});

test('a computer that is off says so with the time, and its chats stay but cannot be pressed', async () => {
  const { tell, rows, text } = await mount();
  await tell({ ...on, state: 'off', seenAt: Date.now() - 3 * 3_600_000 });
  expect(text()).toContain('꺼져 있음 · 3시간 전');
  expect(rows().every((row) => row.props.disabled)).toBe(true);
});

test('its chats are missing: one line says why, with one press; signed out leads to the sign-in', async () => {
  const { asked, tell, rows, text } = await mount();
  const missing = { ...on, state: 'off' as const, seenAt: null, chats: [] };
  const line = () => tree!.root.findByProps({ role: 'status' }), press = () => act(async () => line().findByType('button').props.onClick());
  await tell({ ...missing, why: 'device' });
  for (const word of ['본부', '아직 허락되지 않았어요', '이 컴퓨터']) expect(text()).toContain(word);
  expect(rows()).toHaveLength(0);
  await press();
  expect(asked.at(-1)).toBe('elanous://hq-chats/again');
  await tell({ ...missing, why: 'connecting' });
  expect(line().findAllByType('button')).toHaveLength(0);
  await tell({ ...missing, why: 'signed-out' });
  expect(line().findByType('button').props.children).toBe('로그인');
  await press();
  expect(asked.at(-1)).toBe('elanous://member/sign-in');
  for (const why of OTHER_WHYS) { await tell({ ...missing, why }); expect(line().props['data-elanous-other-why']).toBe(why); expect(String(line().props.children[0])).toMatch(/[가-힣]/u); } // every reason has its Korean sentence
  await tell(on);
  expect(tree!.root.findAllByProps({ role: 'status' }).filter((node) => node.props['data-elanous-other-why'])).toHaveLength(0);
});

test('two hundred chats come twenty at a time; the window is asked for older ones before they are needed, and folding goes back to five', async () => {
  const { asked, tell, rows, text } = await mount();
  const many = (count: number) => ({ ...on, chats: Array.from({ length: count }, (_, n) => ({ id: `m${n}`, title: `대화 ${n}`, createdAt: at(n), updatedAt: at(n), working: false })) });
  const press = (words: string) => act(async () => tree!.root.findAll((node) => node.type === 'button' && node.props.children === words)[0]!.props.onClick());
  await tell(many(30));
  expect(rows()).toHaveLength(5);
  expect(asked).toEqual(['elanous://hq-chats/status']);
  await press('대화 20개 더');
  expect(rows()).toHaveLength(25);
  expect(asked.at(-1)).toBe('elanous://hq-chats/rows?count=45');
  await tell(many(45));
  await press('대화 20개 더');
  expect(rows()).toHaveLength(45);
  expect(asked.at(-1)).toBe('elanous://hq-chats/rows?count=65');
  await tell(many(48));
  expect(text()).toContain('대화 3개 더');
  await press('대화 접기');
  expect(rows()).toHaveLength(5);
  await act(async () => tree!.update(<OtherComputersChats query="대화 4" inMenu />));
  expect(asked.at(-1)).toBe('elanous://hq-chats/rows?count=300');
});
