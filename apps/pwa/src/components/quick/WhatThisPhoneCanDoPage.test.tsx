import { describe, expect, test } from 'bun:test';
import { createElement, type ComponentType } from 'react';
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { AppRouterContext } from 'next/dist/shared/lib/app-router-context.shared-runtime';
import { DaemonContext } from '@/components/providers/DaemonProvider';
import { DaemonClient } from '@/lib/daemon-client';
import WhatPage from '@/app/quick/what/page';

const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 27_2 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148';

function textOf(node: ReactTestInstance | string): string {
  return (typeof node === 'string' ? node : node.children.map(textOf).join(' ')).replace(/\s+/gu, ' ').trim();
}

async function renderWhatPage(opts: {
  baseUrl: string;
  inApp: boolean;
  finger: boolean;
  notice: 'granted' | 'default';
}): Promise<{ words: string; rows: Array<{ id: string; can: string; text: string }>; hasAway: boolean }> {
  const before = ['window', 'document', 'navigator', 'Notification', 'IS_REACT_ACT_ENVIRONMENT'].map(
    (key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const,
  );
  const play = (key: string, value: unknown) => Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  const attrs = new Set<string>([
    ...(opts.inApp ? ['data-phone-app'] : []),
    ...(opts.finger ? ['data-phone-finger'] : []),
  ]);
  const storage = { getItem: () => null, setItem() {}, removeItem() {} };
  play('document', {
    hidden: false,
    addEventListener() {},
    removeEventListener() {},
    activeElement: null,
    cookie: '',
    documentElement: { hasAttribute: (name: string) => attrs.has(name) },
    querySelector: () => null,
  });
  play('window', {
    localStorage: storage,
    sessionStorage: storage,
    location: { search: '' },
    addEventListener() {},
    removeEventListener() {},
    ...(opts.inApp ? { webkit: { messageHandlers: { elanousPhone: { postMessage() {} } } } } : {}),
  });
  play('navigator', {
    language: 'ko-KR',
    userAgent: IPHONE,
    maxTouchPoints: 5, // source: #66374 — standard iPhone touch capability in test
    clipboard: { writeText: async () => {}, readText: async () => '' },
  });
  play('Notification', { permission: opts.notice });
  play('IS_REACT_ACT_ENVIRONMENT', true);

  let tree: ReactTestRenderer | undefined;
  try {
    const client = new DaemonClient({ baseUrl: opts.baseUrl, token: 'test-token', provider: '' });
    const daemon = { client, config: { baseUrl: opts.baseUrl, token: 'test-token', provider: '' }, sessionId: null, setSessionId() {}, setConfig() {} };
    const router = { push() {}, replace() {}, prefetch() {}, refresh() {}, back() {}, forward() {} };
    await act(async () => {
      tree = create(
        createElement(
          AppRouterContext.Provider,
          { value: router as never },
          createElement(DaemonContext.Provider, { value: daemon as never }, createElement(WhatPage as ComponentType)),
        ),
      );
    });
    for (let i = 0; i < 20; i += 1) {
      if (tree!.root.findAll((n) => typeof n.type === 'string' && n.props['data-el'] === 'quick-what.phone').length > 0) break;
      await act(async () => { await new Promise((r) => setTimeout(r, 15)); });
    }
    const rows = tree!.root
      .findAll((n) => typeof n.type === 'string' && typeof n.props['data-what-row'] === 'string')
      .map((n) => ({ id: String(n.props['data-what-row']), can: String(n.props['data-can']), text: textOf(n) }));
    const hasAway = tree!.root.findAll((n) => typeof n.type === 'string' && n.props['data-el'] === 'quick-what.away').length > 0;
    const words = textOf(tree!.root);
    return { words, rows, hasAway };
  } finally {
    await act(async () => { tree?.unmount(); });
    for (const [key, desc] of before) {
      if (desc) Object.defineProperty(globalThis, key, desc);
      else delete (globalThis as Record<string, unknown>)[key];
    }
  }
}

describe('WhatThisPhoneCanDoPage', () => {
  test('renders truthful phone and computer status in Korean', async () => {
    const server = Bun.serve({
      port: 0,
      fetch(req) {
        const url = new URL(req.url);
        if (url.pathname === '/v1/actions') return Response.json({ actions: [{ id: 'ask', title: { ko: '물어보기', en: 'Ask' }, kind: 'ask' }] });
        if (url.pathname === '/v1/quick/texts') return Response.json({ texts: [{ word: 'home', name: '집', text: '서울' }] });
        if (url.pathname === '/v1/quick/links') return Response.json({ links: [{ keyword: 'map', title: '지도', url: 'https://map.example.test/?q={곳}' }] });
        if (url.pathname === '/v1/quick/copied') return Response.json({ enabled: true, entries: [] });
        return Response.json({}, { status: 404 });
      },
    });
    try {
      const baseUrl = `http://127.0.0.1:${server.port}`;
      const view = await renderWhatPage({ baseUrl, inApp: true, finger: true, notice: 'granted' });
      expect(view.words).toContain('이 폰으로 할 수 있는 것');
      expect(view.rows.find((r) => r.id === 'phone.approve')?.can).toBe('true');
      expect(view.rows.find((r) => r.id === 'computer.copied')?.can).toBe('true');

      server.stop(true);
      const away = await renderWhatPage({ baseUrl, inApp: false, finger: false, notice: 'default' });
      expect(away.hasAway).toBe(true);
      expect(away.rows.find((r) => r.id === 'phone.approve')?.can).toBe('false');
      expect(away.rows.find((r) => r.id === 'computer.connection')?.can).toBe('false');
    } finally {
      server.stop(true);
    }
  });
});
