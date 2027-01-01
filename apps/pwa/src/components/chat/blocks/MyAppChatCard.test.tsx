import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act, createElement } from 'react';
import { parseHTML } from 'linkedom';
import { DaemonContext } from '@/components/providers/DaemonProvider';
import type { DaemonClient } from '@/lib/daemon-client';
import type { AppCard } from '../../../../../../src/app-card/card';
import { MyAppChatCard } from './MyAppChatCard';

const originals = {
  navigator: globalThis.navigator,
  window: globalThis.window,
  document: globalThis.document,
  HTMLElement: globalThis.HTMLElement,
  Node: globalThis.Node,
  Event: globalThis.Event,
  act: (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT,
};
let root: import('react-dom/client').Root;
let host: HTMLElement;

const baseCard: AppCard = {
  id: 'hosted:my-app',
  title: 'My Test App',
  kind: 'page',
  state: 'live',
  liveVersion: '1',
  address: 'https://my-app.elanous.app/',
  previewAddress: null,
  runtimeLocation: null,
  changedAt: null,
  availableActions: [],
  versionCount: 1,
};

const card = (usage?: AppCard['instantAiUsage']): AppCard => ({
  id: 'hosted:booking', title: 'Booking', kind: 'page', state: 'live', liveVersion: '4',
  address: null, previewAddress: null, runtimeLocation: null, changedAt: null,
  availableActions: [], versionCount: 1, ...(usage ? { instantAiUsage: usage } : {}),
});

const usage = (calls: number): NonNullable<AppCard['instantAiUsage']> => ({
  calls, since: '2026-12-31T00:00:00Z', source: 'instant-app ask/translate provider attempts',
  sentBytes: 1200, sentSince: '2026-12-31T00:00:00Z', sentSource: 'instant-app ask/translate request bytes', sentLabel: '1.2 KB',
});

beforeEach(async () => {
  const { window } = parseHTML('<!doctype html><html><body><div id="root"></div></body></html>');
  Object.assign(globalThis, { window, document: window.document, HTMLElement: window.HTMLElement, Node: window.Node, Event: window.Event, navigator: { language: 'ko' } });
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

async function renderCard(app: AppCard): Promise<void> {
  const daemon = {
    client: { fetchJson: async () => ({ app }) } as unknown as DaemonClient,
    config: { baseUrl: '', token: '', provider: '' },
    setConfig: () => {},
    sessionId: '',
    setSessionId: () => {},
  };
  await act(async () => {
    root.render(createElement(DaemonContext.Provider, { value: daemon }, createElement(MyAppChatCard, { id: app.id })));
  });
  await act(async () => {
    await Promise.resolve();
  });
}

test('MyAppChatCard renders AI uses when instantAiUsage has calls and renders unreadable line without count when unreadable', async () => {
  Object.assign(globalThis, { navigator: { language: 'en' } });
  await renderCard({
    ...baseCard,
    instantAiUsage: {
      calls: 3,
      tokens: 120,
      sentLabel: '3 calls',
    } as AppCard['instantAiUsage'],
  });
  expect(host.textContent).toContain('AI uses: 3');
  expect(host.querySelector('[data-elanous-app-usage-unreadable]')).toBeNull();

  await renderCard({
    ...baseCard,
    instantAiUsage: {
      unreadable: true,
      source: 'instant-ai-calls',
      line: 'Usage ledger could not be read',
    },
  });
  expect(host.textContent).not.toContain('AI uses:');
  expect(host.querySelector('[data-elanous-app-usage-unreadable]')?.textContent).toBe('Usage ledger could not be read');
});

/** The transcript card asks the owner API once and draws what came back. */
async function draw(app: AppCard) {
  const asked: string[] = [];
  const fetchJson = async (path: string) => { asked.push(path); return { app }; };
  const daemon = { client: { fetchJson } as unknown as DaemonClient, config: { baseUrl: '', token: '', provider: '' }, setConfig: () => {}, sessionId: '', setSessionId: () => {} };
  await act(async () => root.render(createElement(DaemonContext.Provider, { value: daemon }, createElement(MyAppChatCard, { id: app.id }))));
  await act(async () => { await new Promise((r) => setTimeout(r, 5)); });
  return { text: host.textContent ?? '', asked };
}

test('a card that was used says so in one plain line and keeps the page', async () => {
  const { text, asked } = await draw(card(usage(7)));
  expect(asked[0]).toBe('/v1/my-apps/hosted%3Abooking');
  expect(text).toContain('Booking');
  expect(text).toContain('AI 사용 7번');
  // Where the numbers come from stays in the record, not on the card.
  expect(text).not.toContain('instant-app ask/translate');
  expect(text).not.toContain('1.2 KB');
});

test('a card with no recorded use shows no usage line and the page still opens', async () => {
  const none = await draw(card());
  expect(none.text).toContain('Booking');
  expect(none.text).not.toContain('AI 사용');
  const zero = await draw(card(usage(0)));
  expect(zero.text).toContain('Booking');
  expect(zero.text).not.toContain('AI 사용');
});

test('an unreadable usage ledger says so and the page still opens', async () => {
  const unread = await draw({ ...card(), instantAiUsage: { unreadable: true, line: 'Usage ledger could not be read' } });
  expect(unread.text).toContain('Booking');
  expect(unread.text).toContain('AI 사용 횟수를 지금 읽지 못했습니다.');
  expect(unread.text).not.toContain('AI 사용 0번');
});
