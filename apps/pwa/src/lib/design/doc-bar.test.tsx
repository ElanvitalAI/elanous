// DESIGN-DOCS-PHONE-NAME — what a document can do more stands behind one button: it opens, a press on a choice closes it, and a
// button that says afterwards how it went stays in sight.
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act } from 'react';
import { parseHTML } from 'linkedom';
import { DocBar, DocBarMore, DocBarPlace, DocReadOnly } from './doc-bar';

const names = ['window', 'document', 'navigator', 'HTMLElement', 'Node', 'Event', 'localStorage', 'IS_REACT_ACT_ENVIRONMENT'] as const;
const g = globalThis as Record<string, unknown>;
const saved = names.map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const);
let root: import('react-dom/client').Root;
let host: HTMLElement;
let bar: HTMLElement;

beforeEach(async () => {
  const { window } = parseHTML('<!doctype html><html><body><div id="bar"></div><div id="root"></div></body></html>');
  const values: Record<string, unknown> = { window, document: window.document, navigator: window.navigator, HTMLElement: window.HTMLElement, Node: window.Node, Event: window.Event,
    localStorage: { getItem: () => null, setItem: () => undefined, removeItem: () => undefined }, IS_REACT_ACT_ENVIRONMENT: true };
  for (const name of names) Object.defineProperty(globalThis, name, { value: values[name], configurable: true, writable: true });
  host = window.document.getElementById('root') as unknown as HTMLElement;
  bar = window.document.getElementById('bar') as unknown as HTMLElement;
  const { createRoot } = await import('react-dom/client');
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => { root.unmount(); });
  for (const [name, was] of saved) { if (was) Object.defineProperty(globalThis, name, was); else delete g[name]; }
});

const press = async (where: string): Promise<void> => {
  const el = host.ownerDocument.querySelector(where)!;
  for (const kind of ['pointerdown', 'click']) await act(async () => { el.dispatchEvent(new Event(kind, { bubbles: true })); });
};
const open = (): string | null => bar.querySelector('[data-el="design.docs.more"]')!.getAttribute('aria-expanded');

test('one button opens the list; a choice, or a press elsewhere, closes it; a button that reports keeps it open', async () => {
  const done: string[] = [];
  await act(async () => { root.render(<DocBarPlace.Provider value={bar}><p id="text">text</p><DocBar><DocBarMore>
    <button type="button" id="find" onClick={() => done.push('find')}>Find</button>
    <button type="button" id="make" data-says-more onClick={() => done.push('make')}>Make</button>
  </DocBarMore><DocReadOnly /></DocBar></DocBarPlace.Provider>); });
  expect(open()).toBe('false');
  expect(bar.querySelector('[data-el="design.docs.more-list"] [data-el="design.docs.read-only"]')).toBeNull(); // in sight without a press
  expect(bar.querySelector('[data-el="design.docs.read-only"]')?.textContent).toMatch(/Read only|읽기 전용/u);
  await press('[data-el="design.docs.more"]'); expect(open()).toBe('true');
  await press('#make'); expect(open()).toBe('true');
  await press('#find'); expect(open()).toBe('false');
  await press('[data-el="design.docs.more"]'); await press('#text'); expect(open()).toBe('false');
  expect(done).toEqual(['make', 'find']);
});
