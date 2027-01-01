// ENT-SPACE-HOME (내부 문서 `ENTERPRISE-SPACE` §3d):
// Interactive DOM + unit verification for `/space` (Personal / Org switcher, My Apps / Shared Apps,
// Storage usage bar, Trial / Grace badges, /v1/apps fallback, offline guidance, and no retired /market link).
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act, createElement } from 'react';
import { parseHTML } from 'linkedom';
import { DaemonContext } from '@/components/providers/DaemonProvider';
import type { DaemonClient } from '@/lib/daemon-client';
import { computeStorageMeter, computeTrialBadge, formatBytes, type SpaceHomeSnapshot } from '@/lib/space-home';
import { buildMemberGoalTabView, executeGoalTabRun, planGoalTabRun, resolveGoalApproval } from '../../../../../src/market/goal-tab';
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

async function mount(fetchJson: (path?: string) => Promise<unknown>, fetchResponse?: DaemonClient['fetchResponse']) {
  const daemonClient = { fetchJson, fetchResponse } as unknown as DaemonClient;
  const daemon = {
    client: daemonClient,
    config: { baseUrl: '', token: '', provider: '' },
    setConfig: () => {},
    sessionId: '',
    setSessionId: () => {},
  };
  await act(async () => root.render(createElement(DaemonContext.Provider, { value: daemon }, createElement(SpaceHomePage))));
}

test('explains why a company space is unavailable to an email session', async () => {
  await mount(async path => path === '/v1/space/home' ? {
    companySignInRequired: true,
    spaces: [{ id: 'personal', kind: 'personal', slug: 'personal', displayName: 'Personal Space', apps: [] }],
  } : []);
  expect(host.textContent).toContain('Sign in with Google to open company spaces.');
});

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

test('DESKTOP-MY-APP-RUN: Run opens a web app and shows success, then shows a retryable error with Retry when the open fails', async () => {
  const snapshot: SpaceHomeSnapshot = {
    defaultSpaceId: 'personal',
    spaces: [
      {
        id: 'personal',
        kind: 'personal',
        slug: 'personal',
        displayName: 'Personal Space',
        storage: null,
        apps: [
          {
            slug: 'memo-board',
            name: 'Memo Board',
            href: 'https://memo-board--alex.elanous.app',
            kind: 'web-app',
            status: 'live',
          },
        ],
      },
    ],
  };
  await mount(async (path) => {
    if (path === '/v1/space/home') return snapshot;
    throw new Error(`unexpected ${path}`);
  });

  const runBtn = host.querySelector('[data-testid="app-run-memo-board"]') as HTMLButtonElement;
  expect(runBtn).not.toBeNull();
  expect(runBtn.textContent).toBe('Run');

  // Success: window.open returns a window handle.
  (window as unknown as { open: (...args: unknown[]) => unknown }).open = () => ({});
  await act(async () => { runBtn.dispatchEvent(new window.Event('click', { bubbles: true })); });
  expect(host.querySelector('[data-testid="app-run-status-memo-board"]')?.textContent).toBe('Opened');

  // Retryable error: window.open returns null (e.g. popup blocked).
  (window as unknown as { open: (...args: unknown[]) => unknown }).open = () => null;
  await act(async () => { runBtn.dispatchEvent(new window.Event('click', { bubbles: true })); });
  const errorStatus = host.querySelector('[data-testid="app-run-status-memo-board"]');
  expect(errorStatus?.textContent).toContain("Couldn't open");
  const retryBtn = host.querySelector('[data-testid="app-run-retry-memo-board"]') as HTMLButtonElement;
  expect(retryBtn).not.toBeNull();

  // Retry succeeds once window.open starts returning a handle again.
  (window as unknown as { open: (...args: unknown[]) => unknown }).open = () => ({});
  await act(async () => { retryBtn.dispatchEvent(new window.Event('click', { bubbles: true })); });
  expect(host.querySelector('[data-testid="app-run-status-memo-board"]')?.textContent).toBe('Opened');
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

test('MARKET-CORE-GOAL-TAB: opens Goal tab, runs one-line goals through TA graph, renders evidence & approval cards, and enforces pilot in grace mode', async () => {
  const runsBySpace: Record<string, ReturnType<typeof executeGoalTabRun>[]> = { personal: [], org_grace: [] };

  const reactPropsOf = (el: Element) => {
    const key = Object.keys(el).find((k) => k.startsWith('__reactProps$'));
    return key ? (el as unknown as Record<string, Record<string, unknown>>)[key] : undefined;
  };
  const setFieldValue = (el: HTMLInputElement | HTMLSelectElement, value: string) => {
    const onChange = reactPropsOf(el)?.onChange as ((ev: { target: { value: string }; currentTarget: { value: string }; nativeEvent: Event }) => void) | undefined;
    if (onChange) onChange({ target: { value }, currentTarget: { value }, nativeEvent: new window.Event('change') as unknown as Event });
    else el.dispatchEvent(new window.Event('change', { bubbles: true }));
  };
  const submitForm = (form: HTMLFormElement) => {
    const onSubmit = reactPropsOf(form)?.onSubmit as ((ev: { preventDefault(): void }) => void) | undefined;
    if (onSubmit) onSubmit({ preventDefault: () => {} });
    else form.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
  };

  const snapshot: SpaceHomeSnapshot = {
    defaultSpaceId: 'personal',
    spaces: [
      {
        id: 'personal',
        kind: 'personal',
        slug: 'personal',
        displayName: 'Personal Space',
        storage: { usedBytes: 1024, limitBytes: 1024 * 1024 },
        apps: [],
      },
      {
        id: 'org_grace',
        kind: 'org',
        slug: 'grace-co',
        displayName: 'Grace Org',
        role: 'member',
        status: 'grace',
        storage: { usedBytes: 1024, limitBytes: 1024 * 1024 },
        apps: [],
      },
    ],
  };

  await mount(async (path, init) => {
    if (path === '/v1/space/home') return snapshot;
    if (path?.startsWith('/v1/space/goals')) {
      const parsed = new URL(path, 'http://nexus.invalid');
      if (parsed.pathname === '/v1/space/goals' && (!init?.method || init.method === 'GET')) {
        const sid = parsed.searchParams.get('spaceId') ?? 'personal';
        return { ok: true, spaceId: sid, view: buildMemberGoalTabView(runsBySpace[sid] ?? []) };
      }
      if (parsed.pathname === '/v1/space/goals' && init?.method === 'POST') {
        const body = JSON.parse(String(init.body ?? '{}')) as {
          spaceId?: string; goalLine: string; deliverable?: 'pr' | 'doc' | 'research' | 'ops-action' | 'content'; pilot?: boolean;
        };
        const sid = body.spaceId ?? 'personal';
        const list = (runsBySpace[sid] ??= []);
        const run = executeGoalTabRun(planGoalTabRun({
          goalLine: body.goalLine,
          deliverable: body.deliverable,
          pilot: body.pilot,
          runSeq: list.length + 1,
        }));
        list.push(run);
        return { ok: true, spaceId: sid, run, view: buildMemberGoalTabView(list) };
      }
      const m = /^\/v1\/space\/goals\/([^/]+)\/approval$/.exec(parsed.pathname);
      if (m && init?.method === 'POST') {
        const body = JSON.parse(String(init.body ?? '{}')) as { spaceId?: string; decision: 'approved' | 'rejected' };
        const sid = body.spaceId ?? 'personal';
        const runId = decodeURIComponent(m[1]!);
        const list = runsBySpace[sid] ?? [];
        const idx = list.findIndex((r) => r.runId === runId);
        list[idx] = resolveGoalApproval(list[idx]!, { decision: body.decision, by: 'member' });
        return { ok: true, spaceId: sid, run: list[idx], view: buildMemberGoalTabView(list) };
      }
    }
    throw new Error(`unexpected ${path}`);
  });

  // Switch to Goal tab
  const goalTab = host.querySelector('[data-testid="space-view-tab-goal"]')!;
  expect(goalTab).not.toBeNull();
  await act(async () => { goalTab.dispatchEvent(new window.Event('click', { bubbles: true })); });
  expect(host.querySelector('[data-testid="space-goal-tab"]')).not.toBeNull();

  // Submit ops-action one-line goal -> emits TA graph + verified evidence card + pending approval card
  const input = host.querySelector('[data-testid="goal-line-input"]') as HTMLInputElement;
  const select = host.querySelector('[data-testid="goal-deliverable-select"]') as HTMLSelectElement;
  const form = host.querySelector('[data-testid="goal-composer-form"]') as HTMLFormElement;
  await act(async () => {
    setFieldValue(input, 'Restart staging cache cluster');
    setFieldValue(select, 'ops-action');
  });
  await act(async () => {
    submitForm(form);
  });

  const runId = runsBySpace.personal![0]!.runId;
  expect(host.querySelector(`[data-testid="goal-status-${runId}"]`)?.textContent).toBe('awaiting-approval');
  expect(host.querySelector(`[data-testid="goal-evidence-card-${runId}"]`)?.textContent).toContain('Verified Evidence');
  expect(host.querySelector(`[data-testid="goal-approval-card-${runId}"]`)?.textContent).toContain('pending');

  // Approve -> completes with external effects: 1
  const approveBtn = host.querySelector(`[data-testid="goal-approve-${runId}"]`)!;
  await act(async () => { approveBtn.dispatchEvent(new window.Event('click', { bubbles: true })); });
  expect(host.querySelector(`[data-testid="goal-status-${runId}"]`)?.textContent).toBe('completed');
  expect(host.querySelector(`[data-testid="goal-run-${runId}"]`)?.textContent).toContain('external effects: 1');

  // Switch to read-only grace org -> pilot is locked on and enforces 0 external effects
  const graceTab = host.querySelector('[data-testid="space-tab-org_grace"]')!;
  await act(async () => { graceTab.dispatchEvent(new window.Event('click', { bubbles: true })); });
  const pilotCheckbox = host.querySelector('[data-testid="goal-pilot-checkbox"]') as HTMLInputElement;
  expect(pilotCheckbox.checked).toBe(true);
  expect(pilotCheckbox.disabled).toBe(true);

  await act(async () => {
    setFieldValue(host.querySelector('[data-testid="goal-line-input"]') as HTMLInputElement, 'Draft release blog post');
    setFieldValue(host.querySelector('[data-testid="goal-deliverable-select"]') as HTMLSelectElement, 'content');
  });
  await act(async () => {
    submitForm(host.querySelector('[data-testid="goal-composer-form"]') as HTMLFormElement);
  });
  const graceRunId = runsBySpace.org_grace![0]!.runId;
  expect(host.querySelector(`[data-testid="goal-status-${graceRunId}"]`)?.textContent).toBe('completed');
  expect(host.querySelector(`[data-testid="goal-run-${graceRunId}"]`)?.textContent).toContain('external effects: 0');
});

test('desktop fallback displays the confirmed company and role and retries only the confirmation read', async () => {
  const navigatorDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true, value: { userAgent: 'Electron/37.2.0' },
  });
  try {
    const calls: string[] = [];
    await mount(async path => {
      if (path === '/v1/apps') return { apps: [] };
      throw new Error('Space details unavailable');
    }, async (path, init) => {
      if (path.startsWith('/v1/design/boards?space=')) return Response.json({ ok: true, defaultSystemId: null, canLock: false, systems: [] });
      calls.push(init?.method ?? 'GET');
      if (calls.length === 1) {
        expect(JSON.parse(String(init?.body))).toEqual({ code: 'JOIN-K', consentAdminVisibility: true });
        return Response.json({ ok: true, membership: { orgId: 'org-k', memberId: 'company-user' } });
      }
      if (calls.length === 2) return Response.json({ error: 'unavailable' }, { status: 503 });
      return Response.json({ memberId: 'company-user', memberships: [
        { orgId: 'org-k', slug: 'customer-c', displayName: 'Customer C', role: 'member' },
      ] });
    });

    const form = host.querySelector<HTMLFormElement>('form[aria-label="Join a company space"]')!;
    form.querySelector<HTMLInputElement>('[name="company-code"]')!.value = ' JOIN-K ';
    form.querySelector<HTMLInputElement>('[name="company-consent"]')!.checked = true;
    const submit = () => act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    await submit();
    expect(form.textContent).toContain('Cannot confirm your company space or role');
    expect(host.querySelector('h1')?.textContent?.trim()).toBe('Personal Space');
    expect(host.querySelector('[data-testid="space-role-badge"]')).toBeNull();

    await submit();
    expect(calls).toEqual(['POST', 'GET', 'GET']);
    expect(host.querySelector('h1')?.textContent?.trim()).toBe('Customer C');
    expect(host.querySelector('[data-testid="space-role-badge"]')?.textContent).toBe('Member');
    expect(host.querySelector('[data-testid="space-tab-org-k"]')?.getAttribute('aria-selected')).toBe('true');
    expect(host.querySelector('[data-testid="space-storage-card"]')).toBeNull();
  } finally {
    if (navigatorDescriptor) Object.defineProperty(globalThis, 'navigator', navigatorDescriptor);
    else Reflect.deleteProperty(globalThis, 'navigator');
  }
});
