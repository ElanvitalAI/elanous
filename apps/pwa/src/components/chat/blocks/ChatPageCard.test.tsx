import { afterAll, beforeAll, beforeEach, expect, mock, test } from 'bun:test';
import { act } from 'react';
import { parseHTML } from 'linkedom';
import * as provider from '@/components/providers/DaemonProvider';
import { AnswerPage, ChatPageCard, pageSoFar } from './ChatPageCard';

test('an inner section closing does not finish its outer section', () => {
  const head = '<!doctype html><html><body>';
  const nested = '<section id="outer"><section id="inner">Inner</section>';
  expect(pageSoFar(head + nested)).toBeNull();
  expect(pageSoFar(head + nested + '<p>Outer end</p></section>')).toBe(head + nested + '<p>Outer end</p></section></body></html>');
  expect(pageSoFar(head + '<!-- <section>not a section</section> -->')).toBeNull();
  expect(pageSoFar(head + '<script>"<section>"</script><section title="a > b">ok</section>')).toBe(head + '<script>"<section>"</script><section title="a > b">ok</section></body></html>');
  expect(pageSoFar(head + '<section>Ready</section>' + nested)).toBe(head + '<section>Ready</section></body></html>');
});

const names = ['window', 'document', 'navigator', 'HTMLElement', 'Node', 'Event', 'MutationObserver'] as const;
const before = Object.fromEntries(names.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
const real = { ...provider };
const sent: { html: string; at?: string }[] = [];
const opened: string[] = [];
const went: string[] = [];
let status = 200;
let agent = '';
let host: HTMLElement;
let root: import('react-dom/client').Root;
const client = { fetchResponse: async (path: string, init: RequestInit) => {
  expect(path).toBe('/v1/made-pages');
  sent.push(JSON.parse(init.body as string));
  const res = Response.json({ path: `/made/${'a'.repeat(32)}` }, { status });
  Object.defineProperty(res, 'url', { value: 'http://127.0.0.1:9/v1/made-pages' });
  return res;
} };
beforeAll(async () => {
  mock.module('@/components/providers/DaemonProvider', () => ({ ...real, useOptionalDaemon: () => ({ client }) }));
  const { window } = parseHTML('<!doctype html><html><body><div id="root"></div></body></html>');
  for (const key of names) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value: key === 'window' ? window : key === 'navigator' ? { get userAgent() { return agent; }, language: 'ko-KR' } : (window as unknown as Record<string, unknown>)[key] });
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  (window as unknown as { open: unknown }).open = (url: string) => { opened.push(url); return { closed: false, opener: {}, focus() { went.push('focus'); }, close() { went.push('close'); }, location: { replace: (to: string) => { went.push(to); } } }; };
  host = document.getElementById('root')!;
  root = (await import('react-dom/client')).createRoot(host);
}, 60_000);
beforeEach(async () => { sent.length = 0; opened.length = 0; went.length = 0; status = 200; await act(async () => { root.render(null); }); });
afterAll(async () => {
  await act(async () => { root.unmount(); });
  mock.module('@/components/providers/DaemonProvider', () => real);
  for (const key of names) { const was = before[key]; if (was) Object.defineProperty(globalThis, key, was); else Reflect.deleteProperty(globalThis, key); }
  delete (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT;
});

const HTML = '<!doctype html><html><head><title>골목 커피</title></head><body>한 잔</body></html>';
const press = async (what: string): Promise<void> => { await act(async () => { document.querySelector(`[data-elanous-chat-page-${what}]`)!.dispatchEvent(new window.Event('click', { bubbles: true })); await new Promise((done) => setTimeout(done, 20)); }); };
const show = async (): Promise<void> => { await act(async () => { root.render(<AnswerPage html={HTML} drawn code={<code />} />); }); };

test('in the desktop app the page opens in a tab of its own; again, the same address', async () => {
  agent = 'x @elanous/desktop/0.4.28 Electron/37';
  await show();
  await press('browser');
  await press('browser');
  expect(sent.map((row) => [row.html.includes('한 잔'), row.at])).toEqual([[true, undefined], [true, `/made/${'a'.repeat(32)}`]]);
  const link = `elanous://open-in-browser?url=${encodeURIComponent(`http://127.0.0.1:9/made/${'a'.repeat(32)}`)}&tab=own`;
  expect(opened).toEqual([link, link]);
});

test('on the web the tab opens with the press and then gets its page; again, the same tab', async () => {
  agent = 'Mozilla/5.0 Chrome/141';
  await show();
  await press('browser');
  await press('browser');
  const url = `http://127.0.0.1:9/made/${'a'.repeat(32)}`;
  expect(opened).toEqual(['']);
  expect(went).toEqual([url, 'focus', url]);
});

test('when the app does not take the page, the empty tab is closed and the card says what works', async () => {
  agent = 'Mozilla/5.0 Chrome/141';
  status = 500;
  await show();
  await press('browser');
  expect(went).toEqual(['close']);
  expect(host.querySelector('[role="status"].text-destructive')).not.toBeNull();
});

test('every view of one card has its own mark', async () => {
  const load = async (): Promise<Response> => new Response(HTML, { headers: { 'content-type': 'text/html' } });
  await act(async () => { root.render(<><ChatPageCard name="a.html" load={load} /><ChatPageCard name="a.html" load={load} /></>); });
  await press('side');
  const ids = [...document.querySelectorAll('article[data-elanous-chat-page-id]')].map((el) => el.getAttribute('data-elanous-chat-page-id'));
  expect(new Set(ids).size).toBe(2);
  expect(document.querySelector('[data-elanous-chat-page-panel]')!.getAttribute('data-elanous-chat-page-id')).toBe(ids[0]!);
});

// The CEO's Mac 12-28: an invisible button over the whole page took the wheel and the scroll bar.
test('nothing lies over the page of an answer, so it scrolls inside its card', async () => {
  await show();
  const frame = host.querySelector('iframe')!;
  expect(frame).not.toBeNull();
  const box = frame.closest('.h-96')!;
  expect(box.querySelectorAll('button, a, .absolute.inset-0').length).toBe(0);
});
