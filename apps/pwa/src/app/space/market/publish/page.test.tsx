// ENT-MARKET-PUBLISH-UI (0.4.13 P0 · accelerator · ENTERPRISE-SPACE.md):
// Verifies metadata/version/permission validation, live preview, org-internal publish,
// and immediate reflection in colleague-visible org catalog (`기업 안 등재가 동료 화면에 보임`).

import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act, createElement } from 'react';
import { parseHTML } from 'linkedom';
import { DaemonContext } from '@/components/providers/DaemonProvider';
import type { DaemonClient } from '@/lib/daemon-client';
import { MarketPublishView } from './MarketPublishView';
import { validatePublishDraft } from './market-publish-model';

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

async function mountPublish(
  fetchJson: (path: string, init?: RequestInit) => Promise<unknown>,
  initialDraft?: Parameters<typeof MarketPublishView>[0]['initialDraft'],
) {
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
        createElement(MarketPublishView, { orgId: 'org-alpha', initialDraft }),
      ),
    );
  });
}

test('validates metadata, semver, HTTPS entry URL, and distinguishes org-publish vs public review', () => {
  const validOrg = validatePublishDraft({
    slug: 'lesson-builder',
    title: '수업 빌더',
    summary: '수업 교안 작성 도우미',
    description: '',
    version: '1.0.0',
    category: 'education',
    scope: 'org',
    permissions: ['llm:chat', 'bucket:read'],
    entryUrl: 'https://apps.example.test/lesson-builder',
  });
  expect(validOrg).toEqual({ ok: true, errors: [], expectedStatus: 'published-org' });

  const validPublic = validatePublishDraft({
    slug: 'lesson-builder',
    title: '수업 빌더',
    summary: '수업 교안 작성 도우미',
    description: '',
    version: '1.0.0',
    category: 'education',
    scope: 'public',
    permissions: ['llm:chat'],
    entryUrl: 'https://apps.example.test/lesson-builder',
  });
  expect(validPublic.expectedStatus).toBe('pending-review');

  const invalid = validatePublishDraft({
    slug: 'BAD SLUG',
    title: '',
    summary: '',
    description: '',
    version: 'v1',
    category: 'education',
    scope: 'org',
    permissions: [],
    entryUrl: 'javascript:alert(1)',
  });
  expect(invalid.ok).toBe(false);
  expect(invalid.errors).toHaveLength(5);
});

test('publishes an org-internal package and shows it immediately in the colleague catalog list', async () => {
  const calls: Array<{ path: string; method?: string }> = [];
  await mountPublish(
    async (path, init) => {
      calls.push({ path, method: init?.method });
      if (init?.method === 'POST') {
        return {
          listing: {
            slug: 'class-grader',
            title: '과제 채점 도우미',
            version: '1.1.0',
            scope: 'org',
            orgId: 'org-alpha',
            reviewStatus: 'published-org',
            permissions: ['llm:chat', 'fs:read'],
          },
        };
      }
      return { items: [] };
    },
    {
      slug: 'class-grader',
      version: '1.1.0',
      title: '과제 채점 도우미',
      summary: '루브릭 기반으로 과제를 자동 채점합니다.',
    },
  );

  // Live preview reflects metadata immediately
  const preview = host.querySelector('[data-testid="publish-preview"]');
  expect(preview?.textContent).toContain('과제 채점 도우미');
  expect(preview?.textContent).toContain('v1.1.0');

  // Toggle fs:read permission checkbox and verify live preview updates
  const fsCheckbox = host.querySelector('input[type="checkbox"]') as HTMLInputElement;
  await act(async () => {
    fsCheckbox.dispatchEvent(new window.Event('click', { bubbles: true }));
  });
  expect(preview?.textContent).toContain('fs:read');

  // Submit form -> POST /v1/market/packages -> immediately visible in colleague catalog
  const form = host.querySelector('form') as HTMLFormElement;
  await act(async () => {
    form.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
  });

  expect(calls).toContainEqual({ path: '/v1/market/packages', method: 'POST' });
  expect(host.querySelector('[data-testid="publish-notice"]')?.textContent).toContain('동료의 마켓 화면에 바로 표시됩니다');
  const colleagueList = host.querySelector('[data-testid="colleague-org-catalog"]');
  expect(colleagueList?.textContent).toContain('과제 채점 도우미');
  expect(colleagueList?.textContent).toContain('class-grader · v1.1.0');
});
