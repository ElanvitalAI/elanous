// Linkedom driver for the actual board screen. The client is the real in-process Nexus adapter supplied by the scene.
import { createElement, act } from 'react';
import { parseHTML } from 'linkedom';
import type { DesignBoard } from '../../../../desktop/src/design/design-model';
import { DesignBoardScreen } from './DesignBoardScreen';

export async function driveComparisonScreen(
  client: { fetchResponse(path: string, init?: RequestInit): Promise<Response> },
  board: DesignBoard,
  drafts: readonly { label: string; design: DesignBoard }[],
  receipt: { verdict: string } | null,
  label: 'A' | 'B',
) {
  const keys = ['window', 'document', 'navigator', 'HTMLElement', 'Node', 'Event', 'IS_REACT_ACT_ENVIRONMENT'] as const;
  const global = globalThis as unknown as Record<string, unknown>;
  const saved = new Map(keys.map((key) => [key, Object.getOwnPropertyDescriptor(global, key)]));
  const { window } = parseHTML('<!doctype html><html><body><div id="root"></div></body></html>');
  const set = (key: string, value: unknown) => Object.defineProperty(global, key, { value, configurable: true, writable: true });
  set('window', window); set('document', window.document); set('navigator', { language: 'en-US', platform: 'Linux', userAgent: 'SimKit' });
  set('HTMLElement', window.HTMLElement); set('Node', window.Node); set('Event', window.Event); set('IS_REACT_ACT_ENVIRONMENT', true);
  let root: import('react-dom/client').Root | undefined;
  const writes: { path: string; body: string }[] = [];
  const trackedClient = { fetchResponse(path: string, init?: RequestInit) {
    if (init?.method === 'PUT') writes.push({ path, body: String(init.body) });
    return client.fetchResponse(path, init);
  } };
  try {
    const { createRoot } = await import('react-dom/client');
    const host = window.document.getElementById('root')!;
    root = createRoot(host as unknown as HTMLElement);
    await act(async () => { root!.render(createElement(DesignBoardScreen, { id: board.id, client: trackedClient, onOpenFrame: () => {} })); });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    const input = host.querySelector('[data-el="design.compare.import"]');
    if (!input) throw new Error('board screen did not render comparison import');
    Object.defineProperty(input, 'files', { configurable: true, value: [new File([JSON.stringify({ alternatives: drafts, receipt })], 'comparison.json', { type: 'application/json' })] });
    await act(async () => { input.dispatchEvent(new window.Event('change', { bubbles: true })); });
    const cards = host.querySelectorAll('[data-el="design.compare.card"]');
    if (cards.length !== 1) throw new Error(`comparison cards: ${cards.length}; ${host.textContent}`);
    const card = cards[0]!;
    const labels = Array.from(card.querySelectorAll('article h3'), (h) => h.textContent?.split(' · ')[0] ?? '');
    const badge = card.querySelector('[data-el="design.compare.badge"]')?.textContent?.replace(/^SimKit · /, '') ?? '';
    const thumbnails = card.querySelectorAll('[data-el="design.board.thumb"]').length;
    if (thumbnails !== drafts.reduce((n, draft) => n + draft.design.frames.length, 0)) throw new Error(`comparison preview thumbnails: ${thumbnails}`);
    const writesBeforePick = writes.length;
    const button = card.querySelector(`[data-el="design.compare.pick.${label}"]`);
    if (!button) throw new Error(`missing pick ${label} button`);
    await act(async () => { button.dispatchEvent(new window.Event('click', { bubbles: true })); });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    const saved = writes.length === 1 && host.querySelector('h1')?.textContent === drafts.find((d) => d.label === label)?.design.title
      && (host.textContent ?? '').includes(`Saved design ${label}.`);
    return { labels, badge, writesBeforePick, saved, writes };
  } finally {
    if (root) await act(async () => { root!.unmount(); });
    for (const key of keys) {
      const descriptor = saved.get(key);
      if (descriptor) Object.defineProperty(global, key, descriptor); else delete global[key];
    }
  }
}
