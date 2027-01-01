import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act, createElement } from 'react';
import { parseHTML } from 'linkedom';
import { DaemonContext } from '@/components/providers/DaemonProvider';
import type { DaemonClient } from '@/lib/daemon-client';
import { appOpenRequestKey, cellLayoutPolicy } from '@/lib/cell-layout';
import { DESKTOP_APPS } from '@/lib/apps-client';
import { screenWords } from '@/lib/screen-words';
import { AppsView } from './AppsView';
import { consentWords } from './RunnableAppCard';

const card = { id: 'photo-booth', name: 'Photo Booth', icon: '📸', publisher: 'Instructor · KD class', description: 'Take a photo.', verified: true,
  source: 'shared', installed: false, permissions: ['camera'], consent: 'Uses: camera', needsConsent: true, entry: 'https://photo-booth--kd.elanous.app/', consentKey: '1.0.0|https://photo-booth--kd.elanous.app/|camera' };
const rows = [
  { id: 'mine', label: 'My apps', empty: 'No apps yet.', apps: [] },
  { id: 'shared', label: 'Shared with you', empty: 'Nothing yet.', apps: [card] },
  { id: 'market', label: 'Marketplace', empty: 'None.', apps: [] },
];
const originals = { window: globalThis.window, document: globalThis.document, HTMLElement: globalThis.HTMLElement, Node: globalThis.Node, Event: globalThis.Event,
  act: (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT };
let root: import('react-dom/client').Root;
let host: HTMLElement;
const memory = new Map<string, string>();

beforeEach(async () => {
  const { window } = parseHTML('<!doctype html><html><body><div id="root"></div></body></html>');
  Object.assign(window, { localStorage: { getItem: (k: string) => memory.get(k) ?? null, setItem: (k: string, v: string) => { memory.set(k, v); }, removeItem: (k: string) => { memory.delete(k); } } });
  Object.assign(globalThis, { window, document: window.document, HTMLElement: window.HTMLElement, Node: window.Node, Event: window.Event });
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.getElementById('root')!;
  const { createRoot } = await import('react-dom/client');
  root = createRoot(host);
  memory.clear();
});

afterEach(async () => {
  await act(async () => { root.unmount(); });
  Object.assign(globalThis, originals);
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = originals.act;
});

const tick = () => act(async () => { await new Promise((r) => setTimeout(r, 5)); });

test('three rows from one search · Run asks the one line first · Allow opens the app in a chat-page cell and pins it', async () => {
  const asked: string[] = [];
  const fetchResponse = async (path: string, init?: RequestInit) => {
    asked.push(`${init?.method ?? 'GET'} ${path} ${init?.body ?? ''}`.trim());
    if (path.startsWith('/v1/apps/catalog?') || path === '/v1/apps/catalog') return new Response(JSON.stringify({ rows }));
    if (String(init?.body ?? '').includes('"accept":null')) return new Response(JSON.stringify({ error: 'consent-required', consent: 'Uses: camera', permissions: ['camera'], consentKey: card.consentKey }), { status: 409 });
    return new Response(JSON.stringify({ app: { ...card, installed: true, needsConsent: false }, firstRun: true, open: { id: card.id, name: card.name, icon: card.icon, entry: card.entry } }));
  };
  const client = { fetchResponse } as unknown as DaemonClient;
  const went: string[] = [];
  const daemon = { client, config: { baseUrl: '', token: '', provider: '' }, setConfig: () => {}, sessionId: '', setSessionId: () => {} };
  await act(async () => root.render(createElement(DaemonContext.Provider, { value: daemon }, createElement(AppsView, { go: (u: string) => went.push(u) }))));
  await tick();
  // A row with nothing in it is no heading; the box for a code stands in «Shared with you».
  expect([...host.querySelectorAll('[data-elanous-apps-row] h2')].map((h) => h.textContent)).toEqual(['Shared with you']);
  expect(host.querySelector('[data-elanous-apps-row="shared"] [data-elanous-apps-redeem]')).not.toBeNull();
  expect(host.querySelector('input[type=search]')?.getAttribute('placeholder')).toBe(DESKTOP_APPS.searchPlaceholder);
  const text = host.querySelector('[data-elanous-app-card="photo-booth"]')?.textContent ?? '';
  for (const piece of ['Photo Booth', 'Instructor · KD class', 'Take a photo.', 'Verified', 'Run']) expect(text).toContain(piece);

  await act(async () => { (host.querySelector('button[aria-label="Run Photo Booth"]') as HTMLButtonElement).click(); });
  expect(host.querySelector('[data-elanous-app-consent]')?.textContent).toBe('Uses: camera');
  // Run asks the daemon first (not the card's snapshot): it answers the one line, nothing is installed yet.
  expect(asked.filter((a) => a.startsWith('POST'))).toEqual(['POST /v1/apps/catalog/photo-booth/run {"accept":null}']);

  const allow = [...host.querySelectorAll('button')].find((b) => b.textContent === 'Allow and run') as HTMLButtonElement;
  await act(async () => { allow.click(); });
  await tick();
  expect(asked.filter((a) => a.startsWith('POST')).at(-1)).toBe('POST /v1/apps/catalog/photo-booth/run {"accept":"1.0.0|https://photo-booth--kd.elanous.app/|camera"}');
  expect(went).toEqual(['/app/chat/']);
  expect(JSON.parse(memory.get(appOpenRequestKey(cellLayoutPolicy(), null)) ?? 'null')).toEqual({ id: 'photo-booth', name: 'Photo Booth', entry: card.entry, allow: ['camera'] });
  expect(JSON.parse(memory.get(DESKTOP_APPS.recentStorageKey) ?? '[]').map((a: { id: string }) => a.id)).toEqual(['photo-booth']);
});

test('the line of what an app uses is said in Korean; a thing the list does not know stays as written', () => {
  const ko = (text: string) => screenWords(text, true);
  expect(consentWords('Uses: camera, files in this project', ko)).toBe('쓰는 것: 카메라, 이 프로젝트의 파일');
  expect(consentWords('Uses: camera, a new thing', ko)).toBe('쓰는 것: 카메라, a new thing');
  expect(consentWords('Uses nothing on this computer.', ko)).toBe('이 컴퓨터의 것을 쓰지 않습니다.');
});
