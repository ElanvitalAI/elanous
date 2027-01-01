import { expect, test } from 'bun:test';
import { JSDOM } from 'jsdom';
import { drawingDrafts, dropDrawing, keepDrawing } from './design/doc-drafts-idb';
import { browserShelf } from './design/kept-drawing';
import { KEPT_IN_TAB, KEPT_OUTSIDE, OUTSIDE_STORAGE_SCRIPT, outsideStorage } from './outside-storage';

const page = (sign: string): JSDOM => new JSDOM(`<!doctype html><head>${sign}</head>`, { url: 'https://hq.example.app/app/chat/', runScripts: 'outside-only' });

test('behind the door nothing but the look of the page reaches the browser', () => {
  const dom = page('<meta name="elanous-hq-door" content="1">'), w = dom.window, local = w.localStorage, session = w.sessionStorage;
  local.setItem('elanous.chat.draft', 'left here before'); local.setItem('elanous.pwa.theme', 'elanous-dark'); local.setItem('hq-door-near', 'https://hq.private.example.net/app/hq/#go');
  w.eval(OUTSIDE_STORAGE_SCRIPT);
  expect(Object.keys({ ...local }).sort()).toEqual(['elanous.pwa.theme', 'hq-door-near']);
  w.localStorage.setItem('a place made next month', 'the secret plan'); w.sessionStorage.setItem('b', 'two'); w.localStorage.setItem('elanous.pwa.theme', 'elanous-light');
  expect(w.localStorage.getItem('a place made next month')).toBe('the secret plan'); expect(w.localStorage.getItem('not there')).toBeNull(); expect(w.localStorage.length).toBe(3);
  expect([0, 1, 2, 3].map((at) => w.localStorage.key(at))).toEqual(['elanous.pwa.theme', 'hq-door-near', 'a place made next month', null]);
  const near = { 'hq-door-near': 'https://hq.private.example.net/app/hq/#go' }; expect({ ...local }).toEqual({ 'elanous.pwa.theme': 'elanous-light', ...near }); expect(session.length).toBe(0); expect(w.indexedDB).toBeUndefined();
  // The sign-in is over (OutsideLock): this page forgets everything, the browser still knows its look and that it may go straight in.
  w.localStorage.clear(); expect(w.localStorage.getItem('a place made next month')).toBeNull(); expect({ ...local }).toEqual({ 'elanous.pwa.theme': 'elanous-light', ...near });
});
test('which chat was open stays with the tab: a page that is loaded again shows it, the end of the sign-in forgets it', () => {
  const w = page('<meta name="elanous-hq-door" content="1">').window, local = w.localStorage, tab = w.sessionStorage, id = 'elanous.daemon.sessionId';
  const load = (): void => { Object.defineProperty(w, 'localStorage', { configurable: true, value: local }); Object.defineProperty(w, 'sessionStorage', { configurable: true, value: tab }); w.eval(OUTSIDE_STORAGE_SCRIPT); };
  load(); w.localStorage.setItem(id, 'a-random-id'); w.localStorage.setItem('elanous.chat.draft', 'words'); w.sessionStorage.setItem('elanous.chat.begun', '1'); expect({ ...tab }).toEqual({ [id]: 'a-random-id', 'elanous.chat.begun': '1' }); expect({ ...local }).toEqual({});
  load(); expect(w.localStorage.getItem(id)).toBe('a-random-id'); expect(w.sessionStorage.getItem('elanous.chat.begun')).toBe('1'); expect(w.localStorage.getItem('elanous.chat.draft')).toBeNull();
  w.localStorage.clear(); expect({ ...tab }).toEqual({ 'elanous.chat.begun': '1' }); load(); expect(w.localStorage.getItem(id)).toBeNull();
});
test('at the headquarters itself the store of the browser stays as it is', () => {
  const w = page('').window, local = w.localStorage; local.setItem('x', 'y');
  outsideStorage(w as unknown as Window & typeof globalThis, KEPT_OUTSIDE, KEPT_IN_TAB);
  expect(w.localStorage).toBe(local); expect(local.getItem('x')).toBe('y');
});
test('behind the door a drawing that is not saved yet waits in the page', async () => {
  const was = Object.getOwnPropertyDescriptor(globalThis, 'document');
  Object.defineProperty(globalThis, 'document', { configurable: true, value: page('<meta name="elanous-hq-door" content="1">').window.document });
  try {
    expect(await keepDrawing('docs/a.excalidraw', 'lines', 'v1')).toBe(true); expect((await drawingDrafts('docs/a.excalidraw')).map((one) => one.text)).toEqual(['lines']);
    await dropDrawing('docs/a.excalidraw', 'v1'); expect(await drawingDrafts('docs/a.excalidraw')).toEqual([]);
    const drawing = { board: {} as never, base: null, at: 'now' }; await browserShelf()!.put('one', drawing); expect(await browserShelf()!.get('one')).toBe(drawing);
    await browserShelf()!.drop('one'); expect(await browserShelf()!.get('one')).toBeNull();
  } finally { if (was) Object.defineProperty(globalThis, 'document', was); else delete (globalThis as { document?: unknown }).document; }
});
