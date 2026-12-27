// ENT-MARKET-BROWSE-UI (0.4.11 P0 · accelerator · ENTERPRISE-SPACE.md):
// Verifies marketplace search, category & org/public scope filters, detail permission inspection,
// one-click desktop install, and offline fallback.

import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act, createElement } from 'react';
import { parseHTML } from 'linkedom';
import { DaemonContext } from '@/components/providers/DaemonProvider';
import type { DaemonClient } from '@/lib/daemon-client';
import { MarketBrowseView } from './MarketBrowseView';
import { filterMarketItems, type MarketCatalogItem } from './market-browse-model';

const SAMPLE_ITEMS: MarketCatalogItem[] = [
  {
    slug: 'course-quiz',
    title: '강의 퀴즈 생성기',
    summary: '수업 자료에서 객관식 퀴즈를 자동 생성합니다.',
    description: '기업 공용 버킷의 강의 슬라이드를 읽어 주차별 퀴즈를 생성하는 내부 교육 앱입니다.',
    version: '1.2.0',
    category: 'education',
    scope: 'org',
    orgId: 'org-alpha',
    publisher: '교육기획팀',
    permissions: ['fs:read', 'llm:chat', 'bucket:read'],
    desktopSupported: true,
    installed: false,
  },
  {
    slug: 'daily-brief',
    title: '데일리 브리핑',
    summary: '공개 일정 요약 플러그인입니다.',
    description: '매일 아침 핵심 일정을 요약해 주는 공개 마켓 플러그인입니다.',
    version: '2.0.1',
    category: 'productivity',
    scope: 'public',
    publisher: 'Elanous',
    permissions: ['llm:chat'],
    desktopSupported: true,
    installed: false,
  },
];

const originals = {
  window: globalThis.window,
  document: globalThis.document,
  HTMLElement: globalThis.HTMLElement,
  Node: globalThis.Node,
  Event: globalThis.Event,
  actEnvironment: (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT,
};

let root: import('react-dom/client').Root;
let host: HTMLElement;

beforeEach(async () => {
  const { window } = parseHTML('<!doctype html><html><body><div id="root"></div></body></html>');
  Object.assign(globalThis, {
    window,
    document: window.document,
    HTMLElement: window.HTMLElement,
    Node: window.Node,
    Event: window.Event,
  });
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.getElementById('root')!;
  const { createRoot } = await import('react-dom/client');
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => { root.unmount(); });
  Object.assign(globalThis, originals);
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = originals.actEnvironment;
});

async function mountMarket(fetchJson: (path: string, init?: RequestInit) => Promise<unknown>) {
  const daemonClient = { fetchJson } as unknown as DaemonClient;
  const daemon = {
    client: daemonClient,
    config: { baseUrl: '', token: '', provider: '' },
    setConfig: () => {},
    sessionId: '',
    setSessionId: () => {},
  };
  await act(async () => {
    root.render(
      createElement(
        DaemonContext.Provider,
        { value: daemon },
        createElement(MarketBrowseView, { orgId: 'org-alpha', installTarget: 'desktop' }),
      ),
    );
  });
}

test('pure filter model filters by org/public scope, category, and search query', () => {
  expect(filterMarketItems(SAMPLE_ITEMS, { query: '', scope: 'org', category: 'all' }).map((i) => i.slug))
    .toEqual(['course-quiz']);
  expect(filterMarketItems(SAMPLE_ITEMS, { query: '', scope: 'public', category: 'all' }).map((i) => i.slug))
    .toEqual(['daily-brief']);
  expect(filterMarketItems(SAMPLE_ITEMS, { query: '퀴즈', scope: 'all', category: 'education' }).map((i) => i.slug))
    .toEqual(['course-quiz']);
  expect(filterMarketItems(SAMPLE_ITEMS, { query: '존재안함', scope: 'all', category: 'all' })).toEqual([]);
});

test('filters org packages, inspects detail permissions, and completes 1-click desktop install', async () => {
  const calls: Array<{ path: string; method?: string; body?: string }> = [];
  await mountMarket(async (path, init) => {
    calls.push({ path, method: init?.method, body: typeof init?.body === 'string' ? init.body : undefined });
    if (init?.method === 'POST') {
      return { installed: true, slug: 'course-quiz', version: '1.2.0', target: 'desktop' };
    }
    return { items: SAMPLE_ITEMS };
  });

  expect(host.textContent).toContain('강의 퀴즈 생성기');
  expect(host.textContent).toContain('데일리 브리핑');

  // Switch to Enterprise-only scope
  const orgBtn = host.querySelector('[data-scope-filter="org"]') as HTMLButtonElement;
  await act(async () => { orgBtn.dispatchEvent(new window.Event('click', { bubbles: true })); });
  expect(host.textContent).toContain('강의 퀴즈 생성기');
  expect(host.textContent).not.toContain('데일리 브리핑');

  // Open detail view and verify declared permissions
  const detailBtn = host.querySelector('[data-detail-btn="course-quiz"]') as HTMLButtonElement;
  await act(async () => { detailBtn.dispatchEvent(new window.Event('click', { bubbles: true })); });
  expect(host.querySelector('[data-testid="market-detail"]')).not.toBeNull();
  expect(host.textContent).toContain('fs:read');
  expect(host.textContent).toContain('llm:chat');
  expect(host.textContent).toContain('bucket:read');

  // Click one-click desktop install
  const installBtn = host.querySelector('[data-testid="one-click-install"]') as HTMLButtonElement;
  await act(async () => { installBtn.dispatchEvent(new window.Event('click', { bubbles: true })); });

  expect(calls).toContainEqual({
    path: '/v1/market/packages/course-quiz/install',
    method: 'POST',
    body: JSON.stringify({ orgId: 'org-alpha', target: 'desktop', version: '1.2.0' }),
  });
  expect(host.textContent).toContain('데스크톱 설치 완료: 강의 퀴즈 생성기 v1.2.0');
  expect(installBtn.textContent).toBe('설치됨');
});

test('shows offline guidance when marketplace API is unreachable', async () => {
  await mountMarket(async () => { throw new Error('offline'); });
  expect(host.textContent).toContain('마켓 서버에 연결되지 않았습니다');
});

test('legacy internal jobs are hidden from the catalog without changing its contents', async () => {
  const jobs = ['plugin-gap', 'market-chain-steward', 'weekly-rnd-rollup'];
  const catalog = [...jobs.map(slug => ({ ...SAMPLE_ITEMS[0]!, slug, title: slug })), SAMPLE_ITEMS[1]!];
  await mountMarket(async () => ({ items: catalog }));
  for (const name of jobs) {
    expect(host.querySelector(`[data-detail-btn="${name}"]`)).toBeNull();
    expect(host.textContent).not.toContain(name);
  }
  expect(host.querySelector('[data-detail-btn="daily-brief"]')).not.toBeNull();
  expect(catalog.map(item => item.slug)).toEqual([...jobs, 'daily-brief']);
});
