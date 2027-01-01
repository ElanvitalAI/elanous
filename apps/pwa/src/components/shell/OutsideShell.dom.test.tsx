import { afterEach, expect, test } from 'bun:test';
import { JSDOM } from 'jsdom';
import { act, createElement, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { PathnameContext } from 'next/dist/shared/lib/hooks-client-context.shared-runtime';
import { reportAuthRequired, resetAuthRequiredForTests } from '@/lib/auth-required';
import { resetOutsideLockForTests } from '@/lib/outside-lock';
import { OutsideShell, terminalLink } from './OutsideShell';

const keys = ['window', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'Element', 'Node', 'NodeFilter', 'Event', 'CustomEvent', 'MouseEvent', 'KeyboardEvent', 'MutationObserver', 'getComputedStyle', 'requestAnimationFrame', 'cancelAnimationFrame', 'localStorage', 'sessionStorage'] as const;
const saved = Object.fromEntries(keys.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
const fetchWas = globalThis.fetch;
let step = 'open', root: Root | undefined, dom: JSDOM | undefined;
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

afterEach(async () => {
  if (root) await act(async () => root?.unmount());
  root = undefined; dom?.window.close(); resetAuthRequiredForTests(); resetOutsideLockForTests(); globalThis.fetch = fetchWas;
  for (const key of keys) { const had = saved[key]; if (had) Object.defineProperty(globalThis, key, had); else delete (globalThis as Record<string, unknown>)[key]; }
});
async function show(parts: string[], compact: boolean, children: ReactNode = 'the chat'): Promise<Document> {
  dom = new JSDOM('<!doctype html><div id="root"></div>', { url: 'https://hq.example.app/app/chat/', pretendToBeVisual: true });
  for (const key of keys) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value: key === 'window' ? dom.window : (dom.window as unknown as Record<string, unknown>)[key] });
  step = 'open'; globalThis.fetch = (async () => Response.json({ ok: true, step })) as unknown as typeof fetch;
  root = createRoot(dom.window.document.getElementById('root')!);
  await act(async () => { root!.render(createElement(PathnameContext.Provider, { value: '/chat/' }, createElement(OutsideShell, { parts, compact, children }))); });
  return dom.window.document;
}
const press = async (page: Document, what: string): Promise<boolean> => { let went = true; await act(async () => { went = page.querySelector(what)!.dispatchEvent(new dom!.window.MouseEvent('click', { bubbles: true, cancelable: true })); }); return went; };

test('the menu holds the parts that are open, the terminals, and nothing else', async () => {
  const page = await show(['design', 'chat'], true), nav = page.querySelector('nav')!;
  expect([...nav.querySelectorAll('a')].map((one) => one.getAttribute('href')!.replace(/\/$/u, ''))).toEqual(['/chat', '/app/design/link']);
  expect(nav.querySelectorAll('button')).toHaveLength(2); expect(nav.querySelector('[aria-current="page"]')?.getAttribute('href')).toStartWith('/chat');
});
test('the terminals open in the same tab on a phone and in a new one on a computer', () => {
  const phone = terminalLink(true, 'hq.example.app'), computer = terminalLink(false, 'hq.example.app');
  expect(phone.href).toEndWith('/#h=hq'); expect(phone).not.toHaveProperty('target'); expect(computer).toEqual({ href: phone.href, target: '_blank', rel: 'noreferrer' });
});
test('a link inside the chat to a page that is shut here is not followed', async () => {
  const page = await show(['chat'], true, createElement('a', { href: '/settings#ai', id: 'shut' }, 'Settings'));
  expect(await press(page, '#shut')).toBe(false);
});
test('an answer that the finger is missing makes the page ask the door, and it is emptied', async () => {
  const page = await show(['chat'], true); step = 'finger'; await act(async () => { reportAuthRequired('/v1/sessions/store'); await new Promise((done) => setTimeout(done, 5)); });
  expect(page.querySelector('[data-el="outside.finger"]')).not.toBeNull(); expect(page.querySelector('main')).toBeNull(); expect(page.body.textContent).not.toContain('the chat');
});
