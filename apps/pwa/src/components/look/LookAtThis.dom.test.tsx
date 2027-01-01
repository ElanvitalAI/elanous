// LOOK-AT-THIS — the card as a person meets it, with everything that can go wrong: no microphone, silence, a picture too large, no chat open, no
// network, two presses, a sentence that ends before the picture is there. Nothing is sent before Send.
import { afterEach, beforeAll, beforeEach, expect, test } from 'bun:test';
import '@/lib/testing/button-library-first';
import { JSDOM } from 'jsdom';
import { act, createElement } from 'react';
import type { Root } from 'react-dom/client';
import { AppRouterContext } from 'next/dist/shared/lib/app-router-context.shared-runtime';
import { LOOK_BUTTON_EVENT, LOOK_EVENT, LOOK_PICTURE_EVENT, LOOK_ROOM_EVENT, type LookRoomAsk } from '@/lib/look-at-this';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const KEYS = ['window', 'document', 'navigator', 'localStorage', 'HTMLElement', 'Element', 'Node', 'Event', 'CustomEvent', 'MouseEvent', 'KeyboardEvent', 'getComputedStyle', 'requestAnimationFrame', 'cancelAnimationFrame', 'SpeechRecognition'] as const;
const kept = Object.fromEntries(KEYS.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
let dom: JSDOM, root: Root, createRoot: typeof import('react-dom/client').createRoot;
let LookAtThis: typeof import('./LookAtThis').LookAtThis, DaemonContext: typeof import('@/components/providers/DaemonProvider').DaemonContext;
type SendOut = NonNullable<NonNullable<Parameters<typeof LookAtThis>[0]>['send']>;

interface Heard { start(): void; stop(): void; abort(): void; say(text: string): void; fail(code: string): void; onresult?: (e: unknown) => void; onend?: () => void; onerror?: (e: unknown) => void }
let mics: Heard[] = [], opened: string[] = [], sent: { place: { kind: string; id?: string }; files: (File | undefined)[]; words: string }[] = [], chosen: string[] = [];
let sending: () => Promise<{ id: string }> = async () => ({ id: 'chat-new' });
let saved: { role: string; content: string }[] = [];

function install(chat: boolean, mic = true): void {
  dom = new JSDOM(`<!doctype html><body>${chat ? '<div data-hq-capture-chat><textarea></textarea></div>' : ''}<div id="r"></div></body>`, { url: 'http://localhost/app/chat/', pretendToBeVisual: true });
  Object.defineProperty(dom.window.navigator, 'userAgent', { value: 'Mozilla/5.0 Elanous/0.4.33 Electron/40', configurable: true });
  Object.defineProperty(dom.window.navigator, 'language', { value: 'en-US', configurable: true });
  dom.window.Element.prototype.getClientRects = (() => [{}]) as never;
  dom.window.open = ((url: string) => { opened.push(url); return null; }) as never;
  class Recognition { processLocally = false; lang = ''; words = '';
    onresult?: (e: unknown) => void; onend?: () => void; onerror?: (e: unknown) => void;
    constructor() { mics.push(this as unknown as Heard); }
    start() {} abort() { this.onend?.(); } stop() { this.onend?.(); }
    say(text: string) { this.onresult?.({ results: [{ isFinal: true, 0: { transcript: text }, length: 1 }] }); }
    fail(code: string) { this.onerror?.({ error: code, message: code }); }
  }
  for (const key of KEYS) {
    const value = key === 'window' ? dom.window : key === 'SpeechRecognition' ? (mic ? Recognition : undefined) : key === 'getComputedStyle' ? dom.window.getComputedStyle.bind(dom.window) : (dom.window as unknown as Record<string, unknown>)[key];
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  }
}
beforeAll(async () => {
  install(true);
  ({ createRoot } = await import('react-dom/client'));
  ({ LookAtThis } = await import('./LookAtThis'));
  ({ DaemonContext } = await import('@/components/providers/DaemonProvider'));
});
beforeEach(() => { mics = []; opened = []; sent = []; chosen = []; saved = []; sending = async () => ({ id: 'chat-new' }); });
afterEach(async () => {
  await act(async () => root?.unmount());
  for (const key of KEYS) { const was = kept[key]; if (was) Object.defineProperty(globalThis, key, was); else delete (globalThis as Record<string, unknown>)[key]; }
});

const send: SendOut = async (_on, place, items, words) => {
  const done = await sending();
  sent.push({ place, files: items.map((item) => item.file), words });
  return { place, id: place.kind === 'chat' ? place.id : done.id, answers: true };
};
async function mount(chat = true, mic = true): Promise<void> {
  install(chat, mic);
  root = createRoot(dom.window.document.getElementById('r')!);
  const daemon = { client: { fetchJson: async () => ({ messages: saved }) }, config: { baseUrl: '', token: '', provider: '' }, sessionId: 'chat-open', setSessionId: (id: string) => { chosen.push(id); } };
  await act(async () => { root.render(createElement(AppRouterContext.Provider, { value: { push() {} } as never }, createElement(DaemonContext.Provider, { value: daemon as never }, createElement(LookAtThis, { send })))); });
}
const el = <T extends HTMLElement = HTMLElement>(name: string): T | null => dom.window.document.querySelector<T>(`[data-el="${name}"]`);
const card = (): HTMLElement | null => el('look.card');
const seen = (): boolean => !!card() && !card()!.className.includes('invisible');
const words = (): string => el<HTMLTextAreaElement>('look.words')?.value ?? '';
const press = async (): Promise<string> => { const detail = { answer: '' }; await act(async () => { dom.window.dispatchEvent(new dom.window.CustomEvent(LOOK_EVENT, { detail })); }); return detail.answer; };
const button = (step: 'press' | 'release') => act(async () => { dom.window.dispatchEvent(new dom.window.CustomEvent(LOOK_BUTTON_EVENT, { detail: step })); });
const picture = (id: string, more: Record<string, unknown> = { file: { mime: 'image/png', base64: btoa('png') } }) => act(async () => { dom.window.dispatchEvent(new dom.window.CustomEvent(LOOK_PICTURE_EVENT, { detail: { id, over: [], ...more } })); });
const click = (name: string) => act(async () => { el(name)!.click(); });
const type = (text: string) => act(async () => {
  const box = el<HTMLTextAreaElement>('look.words')!;
  Object.getOwnPropertyDescriptor(dom.window.HTMLTextAreaElement.prototype, 'value')!.set!.call(box, text);
  box.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
});
const idOf = (answer: string): string => answer.slice('take:'.length);

test('press, speak, Send: the words and one picture go to the open chat, and nothing before Send', async () => {
  await mount();
  const answer = await press();
  expect(answer).toMatch(/^take:[\w-]+$/);
  expect(seen()).toBe(false); // it would stand in the picture
  expect(mics).toHaveLength(1);
  await picture(idOf(answer));
  expect(seen()).toBe(true); expect(el('look.picture')).not.toBeNull();
  await act(async () => { mics[0]!.say('which is the largest'); mics[0]!.stop(); });
  expect(words()).toBe('which is the largest'); expect(sent).toHaveLength(0);
  await click('look.send');
  expect(sent).toHaveLength(1);
  expect(sent[0]!.place).toMatchObject({ kind: 'chat', id: 'chat-open' }); expect(sent[0]!.files[0]?.name).toBe('screen.png');
  expect(card()).toBeNull();
});

test('two presses: the second ends the speaking and takes no second picture', async () => {
  await mount();
  const answer = await press(); await picture(idOf(answer));
  await act(async () => { mics[0]!.say('this one'); });
  expect(await press()).toBe('done');
  expect(words()).toBe('this one'); expect(mics).toHaveLength(1); expect(sent).toHaveLength(0);
});

test('held button: letting go ends the speaking, also when the sentence is over before the picture is there', async () => {
  await mount();
  await button('press');
  expect(opened).toHaveLength(1); expect(opened[0]).toMatch(/^elanous:\/\/look\/look-/);
  await act(async () => { mics[0]!.say('short'); });
  await button('release');
  expect(seen()).toBe(false); expect(words()).toBe('short');
  await picture(opened[0]!.slice('elanous://look/'.length));
  expect(seen()).toBe(true); expect(words()).toBe('short'); expect(el('look.picture')).not.toBeNull();
});

test('Send while speaking finishes the sentence first', async () => {
  await mount();
  await picture(idOf(await press()));
  await act(async () => { mics[0]!.say('and now'); });
  await click('look.send');
  expect(sent.map((one) => one.words)).toEqual(['and now']);
});

test('silence sends nothing; the person can type instead', async () => {
  await mount();
  await picture(idOf(await press()));
  await act(async () => { mics[0]!.stop(); });
  expect(card()!.textContent).toContain('No speech recognized');
  expect(el<HTMLButtonElement>('look.send')!.disabled).toBe(true); expect(sent).toHaveLength(0);
  await type('what is wrong here'); await click('look.send');
  expect(sent[0]!.words).toBe('what is wrong here');
});

test('no microphone: the card says so, keeps the picture and takes typed words', async () => {
  await mount();
  await picture(idOf(await press()));
  await act(async () => { mics[0]!.fail('not-allowed'); });
  expect(card()!.textContent).toContain('Microphone access was denied');
  expect(el('look.picture')).not.toBeNull();
  await type('look'); await click('look.send');
  expect(sent[0]!.files).toHaveLength(1);
});

test('no speech engine at all: a letting go before that does not end the next try', async () => {
  await mount(true, false);
  await button('press'); await button('release');
  await picture(opened[0]!.slice('elanous://look/'.length));
  expect(seen()).toBe(true); expect(card()!.textContent).toContain('Type the task instead');
  await type('typed'); await click('look.send');
  expect(sent[0]!.words).toBe('typed');
});

test('taken out, too large, or a private window: only the words go', async () => {
  await mount();
  await picture(idOf(await press())); await click('look.remove');
  expect(el('look.picture')).toBeNull();
  expect(dom.window.document.activeElement).toBe(el('look.words')); // Escape still closes the card
  await type('without'); await click('look.send');
  expect(sent[0]!.files).toHaveLength(0);
  for (const [why, line] of [['too-big', 'too large'], ['private', 'private window'], ['odd', 'could not be taken']] as const) {
    await picture(idOf(await press()), { why });
    expect(el('look.no-picture')!.textContent).toContain(line);
    await click('look.close');
  }
});

test('a picture nobody asked for is not shown', async () => {
  await mount();
  await picture('look-other'); expect(card()).toBeNull();
  const answer = await press(); await picture('look-other'); expect(seen()).toBe(false);
  await picture(idOf(answer)); expect(seen()).toBe(true);
});

test('offline: the words and the picture stay, and the next press sends them', async () => {
  await mount();
  await picture(idOf(await press())); await type('again');
  sending = async () => { throw new Error('Failed to fetch'); };
  await click('look.send');
  expect(sent).toHaveLength(0); expect(card()!.textContent).toContain('It was not sent'); expect(words()).toBe('again'); expect(el('look.picture')).not.toBeNull();
  sending = async () => ({ id: 'x' });
  await click('look.send');
  expect(sent).toHaveLength(1);
});

test('no chat on this screen: a small new chat answers in the card, and the next look goes on in it', async () => {
  await mount(false);
  await picture(idOf(await press())); await type('what is this');
  saved = [{ role: 'user', content: 'what is this' }, { role: 'assistant', content: 'A price table.' }];
  await click('look.send');
  expect(sent[0]!.place.kind).toBe('new');
  expect(el('look.answer')!.textContent).toContain('A price table.'); expect(chosen).toEqual([]);
  await picture(idOf(await press())); await type('and the largest');
  await click('look.send');
  expect(sent[1]!.place).toMatchObject({ kind: 'chat', id: 'chat-new' });
  await click('look.open');
  expect(chosen).toEqual(['chat-new']); expect(card()).toBeNull();
});

const EVERYWHERE = { file: { mime: 'image/png', base64: btoa('png') }, over: [{ x: 0, y: 0, width: 4000, height: 4000 }] };
/** What the page tells the window's browser. */
async function toBrowser(run: () => Promise<void>): Promise<string[]> {
  const was = console.log, lines: string[] = [];
  console.log = (...words: unknown[]) => { lines.push(String(words[0])); };
  try { await run(); } finally { console.log = was; }
  return lines.filter((line) => /cover/.test(line));
}

test('the browser fills the window: it makes room for the card and is not put away; the room is given back at the end', async () => {
  await mount(false);
  const asks: boolean[] = [];
  dom.window.addEventListener(LOOK_ROOM_EVENT, (event) => { const ask = (event as unknown as CustomEvent<LookRoomAsk>).detail; asks.push(ask.want); if (ask.want) ask.given = 'beside'; });
  const lines = await toBrowser(async () => {
    await picture(idOf(await press()), EVERYWHERE);
    expect(seen()).toBe(true); expect(asks).toEqual([true]); expect(card()!.style.right).toBe('16px'); expect(card()!.style.left).toBe('');
    // The person goes to another page meanwhile: the card stays, in its usual corner, and the browser is still not put away.
    await act(async () => { dom.window.dispatchEvent(new dom.window.CustomEvent('elanous:browser-page', { detail: false })); });
    expect(seen()).toBe(true); expect(card()!.style.left).toBe('16px');
    await click('look.close');
    expect(asks).toEqual([true, false]);
  });
  expect(lines).toEqual([]);
});

test('nobody can make room: the browser steps aside as before', async () => {
  await mount(false);
  const lines = await toBrowser(async () => { await picture(idOf(await press()), EVERYWHERE); await click('look.close'); });
  expect(lines).toHaveLength(2); expect(lines[1]).toContain('uncover');
});
