// DESIGN-LINK-BUTTON: the person makes a link that only looks, sees it in the list and ends it; a refusal is said in words.
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act } from 'react';
import { parseHTML } from 'linkedom';
import { PhoneLinks } from './PhoneLinkButton';

const kept = { window: globalThis.window, document: globalThis.document, navigator: globalThis.navigator, HTMLElement: globalThis.HTMLElement, Node: globalThis.Node, Event: globalThis.Event };
let root: import('react-dom/client').Root, host: HTMLElement;
beforeEach(async () => {
  const { window } = parseHTML('<!doctype html><html><body><div id="root"></div></body></html>');
  Object.assign(globalThis, { window, document: window.document, HTMLElement: window.HTMLElement, Node: window.Node, Event: window.Event, IS_REACT_ACT_ENVIRONMENT: true });
  globalThis.navigator = window.navigator as Navigator;
  Object.defineProperty(globalThis.navigator, 'language', { value: 'ko-KR', configurable: true });
  host = document.getElementById('root')!;
  root = (await import('react-dom/client')).createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); Object.assign(globalThis, kept); });
const wait = async () => { await act(async () => { await new Promise((done) => setTimeout(done, 20)); }); };
const press = async (what: string) => { await act(async () => { host.querySelector(`[data-el="${what}"]`)!.dispatchEvent(new Event('click', { bubbles: true })); }); await wait(); };

test('a link is asked for seven days, stands in the list and is ended there', async () => {
  let open: object[] = []; const asked: unknown[] = [];
  const client = { fetchResponse: async (_path: string, init?: RequestInit) => {
    if (!init) return Response.json({ ok: true, links: open });
    const body = JSON.parse(String(init.body)) as { action: string }; asked.push(body);
    open = body.action === 'make' ? [{ id: 'l1', look: true, expiresAt: '2027-01-06T00:00:00.000Z' }] : [];
    return Response.json(body.action === 'make' ? { ok: true, id: 'l1', url: 'https://mac.net.ts.net/design-link/x', qr: 'data:image/png;base64,AA==' } : { ok: true });
  } };
  await act(async () => root.render(<PhoneLinks board="icon" client={client as never} />)); await wait();
  await press('design.phone-link.make');
  expect(asked).toEqual([{ action: 'make', board: 'icon', days: 7 }]);
  expect(host.querySelector('[data-el="design.phone-link.url"]')!.getAttribute('value')).toContain('/design-link/x');
  expect(host.textContent).toContain('보기만 · 2027-01-06까지');
  await press('design.phone-link.end');
  expect(asked[1]).toEqual({ action: 'end', id: 'l1' });
  expect(host.querySelector('[data-el="design.phone-link.url"]')).toBeNull();
  expect(host.querySelector('[data-el="design.phone-link.open"]')).toBeNull();
});

test('a computer without a private network says so', async () => {
  const client = { fetchResponse: async (_path: string, init?: RequestInit) => (init ? Response.json({ ok: false, reason: 'no-private-network' }, { status: 503 }) : Response.json({ ok: true, links: [] })) };
  await act(async () => root.render(<PhoneLinks board="icon" client={client as never} />)); await wait();
  await press('design.phone-link.make');
  expect(host.textContent).toContain('사설망에 연결되어 있지 않습니다');
});
