import { afterEach, beforeEach, expect, test } from 'bun:test';
import { GHOSTTY_DEFAULT_LOOK, type GhosttyReading, type TerminalLook } from '../../../../src/ghostty-look/look';
import { chooseFont, chooseTheme, followGhostty, forgetLook, keptLook, readGhosttyLook, subscribeTerminalLook, takeOffLook, terminalLook, TERMINAL_LOOK_KEY, wearGhostty } from './terminal-look';
import { TERM_FONT_KEY } from './term-focus';

const saved = { window: globalThis.window, document: globalThis.document };
let store: Map<string, string>, dark: boolean, style: Map<string, string>, answer: GhosttyReading | null, asked: boolean[];
const reading = (over: Partial<TerminalLook> = {}, light: Partial<TerminalLook> = over): GhosttyReading => ({ found: true, files: ['config'], leftOut: [], dark: { ...GHOSTTY_DEFAULT_LOOK, ...over }, light: { ...GHOSTTY_DEFAULT_LOOK, ...light } });

beforeEach(() => {
  store = new Map(); dark = true; style = new Map(); answer = null; asked = [];
  const localStorage = { getItem: (key: string) => store.get(key) ?? null, setItem: (key: string, value: string) => { store.set(key, value); }, removeItem: (key: string) => { store.delete(key); } };
  Object.assign(globalThis, {
    window: { localStorage, addEventListener: () => {}, matchMedia: (query: string) => ({ matches: query.includes('dark') && dark, addEventListener: () => {} }),
      elanousGhostty: { read: async (follow: boolean) => { asked.push(follow); return answer; }, onChange: () => () => {} } },
    document: { documentElement: { style: { setProperty: (key: string, value: string) => { style.set(key, value); }, removeProperty: (key: string) => { style.delete(key); } } } },
  });
  forgetLook();
});
afterEach(() => { takeOffLook(); Object.assign(globalThis, saved); forgetLook(); });

test('no choice: no look, no colours for the page', () => { expect([terminalLook(), keptLook(), style.size]).toEqual([null, null, 0]); });

test('taking over the Ghostty look and going back: every terminal hears it, the letter size comes back', () => {
  store.set(TERM_FONT_KEY, '17');
  const heard: Array<string | undefined> = []; const off = subscribeTerminalLook((look) => heard.push(look?.background));
  wearGhostty(reading({ background: '#101010', fontSize: 14 }), true);
  expect([store.get(TERM_FONT_KEY), style.get('--term-bg'), keptLook()?.follow]).toEqual(['14', '#101010', true]);
  wearGhostty(reading({ background: '#202020', fontSize: 15 }), true);
  takeOffLook();
  expect([store.get(TERM_FONT_KEY), store.has(TERMINAL_LOOK_KEY), style.size]).toEqual(['17', false, 0]);
  expect(heard).toEqual([undefined, '#101010', '#202020', undefined]);
  off();
});

test('it is kept for the next start; a broken row is no look', () => {
  wearGhostty(reading({ background: '#101010' }), false); forgetLook();
  expect(terminalLook()?.background).toBe('#101010');
  store.set(TERMINAL_LOOK_KEY, '{"from":"ghostty","dark":{"background":"javascript:"}}'); forgetLook();
  expect(terminalLook()).toBeNull();
});

test('light and dark go by the side of the computer', () => {
  wearGhostty(reading({ background: '#101010' }, { background: '#fafafa' }), false);
  expect(terminalLook()?.background).toBe('#101010'); dark = false;
  expect(terminalLook()?.background).toBe('#fafafa');
});

test('a theme of the list keeps font and letters, ends the following and needs no Ghostty', () => {
  wearGhostty(reading({ fontFamily: ['D2Coding'], palette: { 200: '#010101' } }), true); chooseTheme('Dracula');
  expect(keptLook()).toMatchObject({ from: 'list', follow: false });
  expect(terminalLook()).toMatchObject({ background: '#282a36', fontFamily: ['D2Coding'] });
  expect(terminalLook()!.palette[200]).toBeUndefined();
  expect(chooseFont('Menlo')).toBe(true);
  expect(terminalLook()!.fontFamily).toEqual(['Menlo', 'D2Coding']);
  expect(chooseFont('x"; color: red')).toBe(false);
  followGhostty(true); expect(keptLook()?.follow).toBe(false);
});

test('following: a change of the file changes the terminals; a file that is away for a moment does not', async () => {
  const wait = () => new Promise((r) => setTimeout(r, 5));
  wearGhostty(reading({ background: '#101010' }), false); answer = reading({ background: '#303030' });
  followGhostty(true); await wait();
  expect([terminalLook()?.background, asked.at(-1)]).toEqual(['#303030', true]);
  answer = { ...reading({}), found: false }; followGhostty(true); await wait();
  expect(terminalLook()?.background).toBe('#303030');
  followGhostty(false); expect(asked.at(-1)).toBe(false);
});

test('an answer of the app is checked before it is used', async () => {
  answer = { found: true, dark: { background: 'red' } } as unknown as GhosttyReading;
  expect(await readGhosttyLook()).toBeNull();
});
