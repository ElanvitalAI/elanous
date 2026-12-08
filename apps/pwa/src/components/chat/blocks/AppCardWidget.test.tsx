import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act, createElement } from 'react';
import { parseHTML } from 'linkedom';
import { DaemonContext } from '@/components/providers/DaemonProvider';
import type { DaemonClient } from '@/lib/daemon-client';
import { pushToolCards, type ChatBlock } from '@/lib/chat-runtime';
import { appOpenRequestKey, cellLayoutPolicy } from '@/lib/cell-layout';
import { AppCardWidget } from './AppCardWidget';

const card = { id: 'photo-booth', name: 'Photo Booth', icon: '📸', publisher: 'Instructor · KD class', description: 'Take a photo.', verified: true,
  source: 'shared', installed: false, permissions: ['camera'], consent: 'Uses: camera', needsConsent: true, entry: 'https://photo-booth--kd.elanous.app/', consentKey: 'k1' };
const originals = { window: globalThis.window, document: globalThis.document, HTMLElement: globalThis.HTMLElement, Node: globalThis.Node, Event: globalThis.Event,
  act: (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT };
let root: import('react-dom/client').Root;
let host: HTMLElement;
const memory = new Map<string, string>();

beforeEach(async () => {
  memory.clear();
  const { window } = parseHTML('<!doctype html><html><body><div id="root"></div></body></html>');
  Object.assign(window, { localStorage: { getItem: (k: string) => memory.get(k) ?? null, setItem: (k: string, v: string) => { memory.set(k, v); }, removeItem: (k: string) => { memory.delete(k); } } });
  Object.assign(globalThis, { window, document: window.document, HTMLElement: window.HTMLElement, Node: window.Node, Event: window.Event });
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.getElementById('root')!;
  const { createRoot } = await import('react-dom/client');
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => { root.unmount(); });
  Object.assign(globalThis, originals);
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = originals.act;
});

test('the app_card tool answer becomes one app_card block (once), the pill never shows its raw output', () => {
  const blocks: ChatBlock[] = [];
  expect(pushToolCards(blocks, { appCard: card, output: 'Here is Photo Booth.' })).toBe(true);
  pushToolCards(blocks, { appCard: card, output: 'Here is Photo Booth.' });
  expect(blocks.filter((b) => b.kind === 'app_card').length).toBe(1);
});

test('the chat card: Run → the one line → Allow opens the app in a chat-page cell', async () => {
  const posted: string[] = [];
  const fetchResponse = async (path: string, init?: RequestInit) => {
    posted.push(`${path} ${init?.body ?? ''}`);
    if (String(init?.body ?? '').includes('"accept":null')) return new Response(JSON.stringify({ error: 'consent-required', consent: 'Uses: camera', permissions: ['camera'], consentKey: 'k1' }), { status: 409 });
    return new Response(JSON.stringify({ app: { ...card, installed: true, needsConsent: false }, firstRun: true, open: { id: card.id, name: card.name, icon: card.icon, entry: card.entry } }));
  };
  const daemon = { client: { fetchResponse } as unknown as DaemonClient, config: { baseUrl: '', token: '', provider: '' }, setConfig: () => {}, sessionId: '', setSessionId: () => {} };
  const went: string[] = [];
  await act(async () => root.render(createElement(DaemonContext.Provider, { value: daemon }, createElement(AppCardWidget, { app: card as never, go: (u: string) => went.push(u) }))));
  const text = host.textContent ?? '';
  for (const piece of ['Photo Booth', 'Instructor · KD class', 'Verified', 'Run']) expect(text).toContain(piece);
  await act(async () => { (host.querySelector('button[aria-label="Run Photo Booth"]') as HTMLButtonElement).click(); });
  expect(host.querySelector('[data-elanous-app-consent]')?.textContent).toBe('Uses: camera');
  await act(async () => { ([...host.querySelectorAll('button')].find((b) => b.textContent === 'Allow and run') as HTMLButtonElement).click(); });
  await act(async () => { await new Promise((r) => setTimeout(r, 5)); });
  expect(posted).toEqual(['/v1/apps/catalog/photo-booth/run {"accept":null}', '/v1/apps/catalog/photo-booth/run {"accept":"k1"}']);
  expect(went).toEqual(['/app/chat/']);
  expect(JSON.parse(memory.get(appOpenRequestKey(cellLayoutPolicy(), null)) ?? 'null')?.id).toBe('photo-booth');
});

test('a chat card made before the install opens at once later: the daemon, not the card, decides (no second confirm)', async () => {
  const posted: string[] = [];
  const fetchResponse = async (path: string, init?: RequestInit) => {
    posted.push(`${path} ${init?.body ?? ''}`);
    return new Response(JSON.stringify({ app: { ...card, installed: true, needsConsent: false }, firstRun: false, open: { id: card.id, name: card.name, icon: card.icon, entry: card.entry } }));
  };
  const daemon = { client: { fetchResponse } as unknown as DaemonClient, config: { baseUrl: '', token: '', provider: '' }, setConfig: () => {}, sessionId: '', setSessionId: () => {} };
  const went: string[] = [];
  await act(async () => root.render(createElement(DaemonContext.Provider, { value: daemon }, createElement(AppCardWidget, { app: card as never, go: (u: string) => went.push(u) }))));
  await act(async () => { (host.querySelector('button[aria-label="Run Photo Booth"]') as HTMLButtonElement).click(); });
  await act(async () => { await new Promise((r) => setTimeout(r, 5)); });
  expect([posted, host.querySelector('[data-elanous-app-consent]'), went]).toEqual([['/v1/apps/catalog/photo-booth/run {"accept":null}'], null, ['/app/chat/']]);
});
