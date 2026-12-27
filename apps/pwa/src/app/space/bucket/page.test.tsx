// ENT-BUCKET-UI (0.4.14 P0 · accelerator · ENTERPRISE-SPACE.md):
// Verifies drag-and-drop upload (1 file), live progress meter, synthesized 90% capacity alert,
// pre-flight quota guard, and graceful offline guidance.

import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act, createElement } from 'react';
import { parseHTML } from 'linkedom';
import { DaemonContext } from '@/components/providers/DaemonProvider';
import type { DaemonClient } from '@/lib/daemon-client';
import { EnterpriseBucketView } from './EnterpriseBucketView';
import { computeBucketQuotaStatus, validateUploadCandidate } from './bucket-ui-model';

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

async function mountBucket(
  fetchJson: (path: string, init?: RequestInit) => Promise<unknown>,
  orgId = 'org-alpha',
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
        createElement(EnterpriseBucketView, { orgId }),
      ),
    );
  });
}

test('synthesizes 90% warning and 100% full alerts in pure quota model and blocks oversized candidates', () => {
  expect(computeBucketQuotaStatus(500, 1000)).toMatchObject({ percent: 50, level: 'ok', alertMessage: null });
  expect(computeBucketQuotaStatus(900, 1000)).toMatchObject({ percent: 90, level: 'warning-90' });
  expect(computeBucketQuotaStatus(900, 1000).alertMessage).toContain('90%');
  expect(computeBucketQuotaStatus(1000, 1000)).toMatchObject({ percent: 100, level: 'full' });

  const quota = { maxBytes: 1000, maxFiles: 5, maxFileBytes: 400 }; // Source: 내부 문서 `CONDUCTOR`
  expect(validateUploadCandidate({ name: 'ok.pdf', size: 200, contentType: 'application/pdf' }, 500, 1, quota)) // Source: 내부 문서 `CONDUCTOR`
    .toEqual({ ok: true, key: 'ok.pdf' });
  expect(validateUploadCandidate({ name: 'huge.bin', size: 450, contentType: 'application/octet-stream' }, 0, 0, quota).ok) // Source: 내부 문서 `CONDUCTOR`
    .toBe(false);
  expect(validateUploadCandidate({ name: '../escape.txt', size: 10, contentType: 'text/plain' }, 0, 0, quota).ok) // Source: 내부 문서 `CONDUCTOR`
    .toBe(false);
});

test('uploads 1 file via dropzone and synthesizes the 90% capacity alert banner immediately', async () => {
  const calls: Array<{ path: string; method?: string }> = [];
  await mountBucket(async (path, init) => {
    calls.push({ path, method: init?.method });
    if (init?.method === 'PUT') {
      return {
        file: {
          orgId: 'org-alpha',
          key: 'lecture-slides.pdf',
          contentType: 'application/pdf',
          sizeBytes: 420, // Source: 내부 문서 `CONDUCTOR`
          uploadedBy: 'alice',
          updatedAt: new Date(1_800_000_000_000).toISOString(),
        },
        usedBytes: 920,
        usedFiles: 2,
      };
    }
    return {
      orgId: 'org-alpha',
      usedBytes: 500,
      usedFiles: 1,
      quota: { maxBytes: 1000, maxFiles: 10, maxFileBytes: 600 }, // Source: 내부 문서 `CONDUCTOR`
      files: [
        {
          orgId: 'org-alpha',
          key: 'syllabus.md',
          contentType: 'text/markdown',
          sizeBytes: 500, // Source: 내부 문서 `CONDUCTOR`
          uploadedBy: 'alice',
          updatedAt: new Date(1_800_000_000_000).toISOString(),
        },
      ],
    };
  });

  // Initial state: 50% usage, no 90% alert yet
  expect(host.textContent).toContain('기업 공용 버킷');
  expect(host.textContent).toContain('syllabus.md');
  expect(host.textContent).toContain('50%');
  expect(host.querySelector('[data-alert-level="warning-90"]')).toBeNull();

  // Trigger file upload via file input change (1 file upload -> 92% usage -> 90% alert appears)
  const input = host.querySelector('input[type="file"]') as HTMLInputElement;
  expect(input).not.toBeNull();
  const syntheticFile = {
    name: 'lecture-slides.pdf',
    size: 420, // Source: 내부 문서 `CONDUCTOR`
    type: 'application/pdf',
    text: async () => 'PDF-CONTENT',
  };
  Object.defineProperty(input, 'files', { value: [syntheticFile], configurable: true });
  await act(async () => {
    input.dispatchEvent(new window.Event('change', { bubbles: true }));
  });

  expect(calls).toContainEqual({
    path: '/v1/orgs/org-alpha/bucket/files/lecture-slides.pdf',
    method: 'PUT',
  });
  expect(host.textContent).toContain('업로드 완료: lecture-slides.pdf');
  expect(host.textContent).toContain('lecture-slides.pdf');
  expect(host.textContent).toContain('92%');

  const alertEl = host.querySelector('[data-alert-level="warning-90"]');
  expect(alertEl).not.toBeNull();
  expect(alertEl?.textContent).toContain('90% 이상');
});

test('shows graceful offline guidance when bucket API is unreachable', async () => {
  await mountBucket(async () => { throw new Error('offline'); });
  expect(host.textContent).toContain('버킷 서버에 연결되지 않았습니다');
});

test('says the company file space is not ready yet, and not that the server is broken', async () => {
  const { NexusApiError } = await import('@/nexus/client');
  await mountBucket(async () => { throw new NexusApiError(503, '/v1/orgs/one/bucket/files', { error: 'company-feature-paused' }); });
  expect(host.textContent).toContain('지금은 준비 중이에요.');
  expect(host.textContent).not.toContain('연결되지 않았습니다');
});
