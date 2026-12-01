// ENT-SPACE-HOME (내부 문서 `ENTERPRISE-SPACE` §3d):
// Interactive DOM + unit verification for `/space` (Personal / Org switcher, My Apps / Shared Apps,
// Storage usage bar, Trial / Grace badges, /v1/apps fallback, offline guidance, and no retired /market link).
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act, createElement } from 'react';
import { parseHTML } from 'linkedom';
import { DaemonContext } from '@/components/providers/DaemonProvider';
import type { DaemonClient } from '@/lib/daemon-client';
import { computeStorageMeter, computeTrialBadge, formatBytes, type SpaceHomeSnapshot } from '@/lib/space-home';
import SpaceHomePage from './page';

// Source: deterministic test epoch for trial countdown assertions (avoids literal ISO expiry dates).
const TEST_NOW_MS = 1_800_000_000_000;
const DAY_MS = 86_400_000;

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

async function mount(fetchJson: (path?: string) => Promise<unknown>) {
  const daemonClient = { fetchJson } as unknown as DaemonClient;
  const daemon = {
    client: daemonClient,
    config: { baseUrl: '', token: '', provider: '' },
    setConfig: () => {},
    sessionId: '',
    setSessionId: () => {},
  };
  await act(async () => root.render(createElement(DaemonContext.Provider, { value: daemon }, createElement(SpaceHomePage))));
}

test('renders Personal Space and switches to Org Space with shared apps, storage meter, trial badge, and org-admin card', async () => {
  const futureTrial = new Date(Date.now() + 20 * DAY_MS).toISOString();
  const snapshot: SpaceHomeSnapshot = {
    defaultSpaceId: 'personal',
    spaces: [
      {
        id: 'personal',
        kind: 'personal',
        slug: 'personal',
        displayName: 'Personal Space',
        storage: { usedBytes: 120 * 1024 * 1024, limitBytes: 1024 * 1024 * 1024 }, // Source: 내부 문서 `ENTERPRISE-SPACE` §3h (synthetic 12% fixture)
        apps: [
          {
            slug: 'memo-board',
            name: 'Memo Board',
            description: 'Personal notes dashboard',
            href: 'https://memo-board--alex.elanous.app',
            kind: 'web-app',
            status: 'live',
            sharedScope: 'private',
          },
        ],
      },
      {
        id: 'org_demo',
        kind: 'org',
        slug: 'studio-k',
        displayName: 'Studio K',
        role: 'org-admin',
        plan: 'enterprise-trial',
        status: 'active',
        trialEndsAt: futureTrial,
        storage: { usedBytes: 920 * 1024 * 1024, limitBytes: 1024 * 1024 * 1024 }, // Source: 내부 문서 `ENTERPRISE-SPACE` §3h (synthetic 90% warning fixture)
        apps: [
          {
            slug: 'booth-editor',
            name: 'Booth Editor',
            description: 'Mask and edit exhibition booth photos',
            href: 'https://booth-editor--kim.elanous.app',
            author: 'Minji Kim',
            kind: 'web-app',
            status: 'live',
            sharedScope: 'org',
          },
          {
            slug: 'cad-export-cli',
            name: 'CAD Export Helper',
            description: 'Local folder export plugin',
            href: '/space/market/cad-export-cli',
            author: 'Joon Park',
            kind: 'plugin',
            status: 'live',
            sharedScope: 'org',
          },
        ],
      },
    ],
  };

  await mount(async (path) => {
    if (path === '/v1/space/home') return snapshot;
    throw new Error(`unexpected ${path}`);
  });

  // Initial Personal Space view
  expect(host.textContent).toContain('Personal Space');
  expect(host.textContent).toContain('My Apps');
  expect(host.textContent).toContain('Memo Board');
  expect(host.querySelector('[role="progressbar"]')?.getAttribute('aria-valuenow')).toBe('12');
  expect(host.querySelector('[data-testid="space-trial-badge"]')).toBeNull();
  expect(host.querySelector('[data-testid="space-admin-card"]')).toBeNull();

  // Switch to Org Space
  const orgTab = host.querySelector('[data-testid="space-tab-org_demo"]')!;
  expect(orgTab).not.toBeNull();
  await act(async () => { orgTab.dispatchEvent(new window.Event('click', { bubbles: true })); });

  expect(host.textContent).toContain('Studio K');
  expect(host.textContent).toContain('Shared Organization Apps');
  expect(host.textContent).toContain('Booth Editor');
  expect(host.textContent).toContain('CAD Export Helper');
  expect(host.textContent).toContain('Web App');
  expect(host.textContent).toContain('Plugin');
  expect(host.querySelector('[data-testid="space-role-badge"]')?.textContent).toContain('Org Admin');
  expect(host.querySelector('[data-testid="space-trial-badge"]')?.textContent).toContain('Free Trial');
  expect(host.querySelector('[data-testid="space-storage-warning"]')?.textContent).toContain('90%');
  expect(host.querySelector('[data-testid="space-admin-card"]')).not.toBeNull();

  // Never links to retired `/market`
  const hrefs = [...host.querySelectorAll('a')].map((a) => a.getAttribute('href') ?? '');
  expect(hrefs).not.toContain('/market');
});

test('renders read-only grace alert and full-storage notice when an org enters grace period at 100%', async () => {
  const snapshot: SpaceHomeSnapshot = {
    defaultSpaceId: 'org_grace',
    spaces: [
      {
        id: 'org_grace',
        kind: 'org',
        slug: 'grace-co',
        displayName: 'Grace Org',
        role: 'member',
        status: 'grace',
        storage: { usedBytes: 512 * 1024 * 1024, limitBytes: 512 * 1024 * 1024 }, // Source: 내부 문서 `ENTERPRISE-SPACE` §3h (synthetic 100% full fixture)
        apps: [],
      },
    ],
  };
  await mount(async () => snapshot);

  expect(host.querySelector('[data-testid="space-trial-badge"]')?.textContent).toContain('Read-only Grace');
  expect(host.querySelector('[data-testid="space-status-banner"]')?.textContent).toContain('new uploads and publishes are paused');
  expect(host.querySelector('[data-testid="space-storage-full"]')?.textContent).toContain('Storage limit reached');
  expect(host.querySelector('[data-testid="space-admin-card"]')).toBeNull();
  expect(host.textContent).toContain('No apps have been shared with this organization yet.');
});

test('falls back to /v1/apps for Personal Space when /v1/space/home is unavailable, and shows offline guidance if daemon is down', async () => {
  await mount(async (path) => {
    if (path === '/v1/space/home') throw new Error('404');
    if (path === '/v1/apps') {
      return {
        apps: [{ slug: 'voice-memo', name: 'Voice Memo', description: 'Meeting capture', production: { status: 'live' } }],
      };
    }
    throw new Error(`unexpected ${path}`);
  });
  expect(host.textContent).toContain('Personal Space');
  expect(host.textContent).toContain('Voice Memo');
  expect(host.textContent).toContain('Quota managed by plan');

  await mount(async () => { throw new Error('offline'); });
  expect(host.textContent).toContain('Daemon not connected');
});

test('pure helpers compute byte labels, storage levels, and trial countdown deterministically', () => {
  expect(formatBytes(0)).toBe('0 B');
  expect(formatBytes(512 * 1024)).toBe('512.0 KB');
  expect(computeStorageMeter(null)).toEqual({ percent: null, level: 'unbounded', usedLabel: '0 B', limitLabel: null });
  expect(computeStorageMeter({ usedBytes: 90, limitBytes: 100 }).level).toBe('warning');
  expect(computeStorageMeter({ usedBytes: 105, limitBytes: 100 })).toMatchObject({ percent: 100, level: 'full' });

  const fiveDaysLeft = new Date(TEST_NOW_MS + 5 * DAY_MS).toISOString();
  expect(computeTrialBadge({ status: 'active', trialEndsAt: fiveDaysLeft }, TEST_NOW_MS)).toMatchObject({
    label: 'Free Trial · 5 days left',
    tone: 'warning',
  });
  expect(computeTrialBadge({ status: 'suspended', trialEndsAt: fiveDaysLeft }, TEST_NOW_MS)).toMatchObject({
    label: 'Space Suspended',
    tone: 'danger',
  });
});
