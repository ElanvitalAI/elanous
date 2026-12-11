// ENT-ADMIN-UI (0.4.17 P0 · accelerator · 내부 문서 `ENTERPRISE-SPACE` §3d, §7):
// Verifies:
//   1. Non-admin roles (`member`, `guest`, `unauthenticated`) receive 403 Forbidden and ZERO admin data leaks in DOM.
//   2. `org-admin` and `platform-admin` receive 200 and can inspect members, storage bar, trial badge,
//      toggle `appApprovalRequired`, approve/reject pending publishes, issue & revoke signup codes.

import { afterEach, describe, expect, test } from 'bun:test';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { parseHTML } from 'linkedom';
import { EnterpriseAdminView } from './EnterpriseAdminView';
import { evaluateAdminAccess, toggleAppApprovalSetting, type OrgAdminWorkspaceState } from './admin-ui-model';

const FIXTURE_STATE: OrgAdminWorkspaceState = {
  orgId: 'org-k',
  orgName: 'Customer K',
  plan: 'enterprise-trial',
  trialEndsAt: '2027-06-30',
  inGrace: false,
  bucketUsedBytes: 450_000_000, // Source: 내부 문서 `ENTERPRISE-SPACE` §3h (storage usage fixture)
  bucketQuotaBytes: 1_000_000_000, // Source: 내부 문서 `ENTERPRISE-SPACE` §3h (storage quota fixture)
  appApprovalRequired: false,
  members: [
    { memberId: 'm1', name: 'Alice Kim', email: 'alice@k.example', role: 'org-admin', joinedAt: '2027-01-04', status: 'active' },
    { memberId: 'm2', name: 'Bob Park', email: 'bob@k.example', role: 'member', joinedAt: '2027-01-05', status: 'active' },
  ],
  signupCodes: [
    { code: 'K-BOOT-2027', startsAt: '2027-01-01', endsAt: '2027-06-30', uses: 12, maxUses: 50, revokedAt: null }, // Source: 내부 문서 `ENTERPRISE-SPACE` §3b (signup code batch fixture)
  ],
  pendingPublishes: [
    { itemId: 'app-booth-1', name: 'Booth Editor', kind: 'web-app', submittedBy: 'bob@k.example', submittedAt: '2027-01-06', status: 'pending' },
  ],
};

function mountView(element: React.ReactElement): { doc: Document; container: HTMLElement; unmount: () => void } {
  const { window, document } = parseHTML('<!doctype html><html><body><div id="root"></div></body></html>');
  const prevWindow = globalThis.window;
  const prevDocument = globalThis.document;
  const prevNavigator = globalThis.navigator;
  (globalThis as unknown as { window: unknown }).window = window;
  (globalThis as unknown as { document: unknown }).document = document;
  (globalThis as unknown as { navigator: unknown }).navigator = window.navigator;
  (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

  const container = document.getElementById('root')! as unknown as HTMLElement;
  let root: Root | null = null;
  act(() => {
    root = createRoot(container);
    root.render(element);
  });

  return {
    doc: document as unknown as Document,
    container,
    unmount: () => {
      act(() => { root?.unmount(); });
      (globalThis as unknown as { window: unknown }).window = prevWindow;
      (globalThis as unknown as { document: unknown }).document = prevDocument;
      (globalThis as unknown as { navigator: unknown }).navigator = prevNavigator;
    },
  };
}

const cleanups: Array<() => void> = [];
afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()!();
});

describe('ENT-ADMIN-UI (0.4.17 P0): /space/admin access gate & management workflows', () => {
  test('denies member, guest, and unauthenticated viewers with 403 and exposes zero member/code data', () => {
    for (const role of ['member', 'guest', 'unauthenticated'] as const) {
      expect(evaluateAdminAccess(role)).toMatchObject({ allowed: false, statusCode: 403 });
      const mounted = mountView(<EnterpriseAdminView viewerRole={role} initialState={FIXTURE_STATE} />);
      cleanups.push(mounted.unmount);

      const forbidden = mounted.container.querySelector('[data-testid="enterprise-admin-forbidden"]');
      expect(forbidden).not.toBeNull();
      expect(forbidden?.getAttribute('data-status')).toBe('403');
      expect(mounted.container.textContent).not.toContain('alice@k.example');
      expect(mounted.container.textContent).not.toContain('K-BOOT-2027');
    }
  });

  test('shows credit and Pod usage alongside members and signup codes', () => {
    const mounted = mountView(<EnterpriseAdminView viewerRole="org-admin" initialState={FIXTURE_STATE} />);
    cleanups.push(mounted.unmount);
    expect(mounted.container.textContent).toContain('alice@k.example');
    expect(mounted.container.textContent).toContain('K-BOOT-2027');
    expect(mounted.container.textContent).toContain('Credit usage');
    expect(mounted.container.textContent).toContain('Pod usage');
    expect(mounted.container.textContent).toContain('Credit usage: Unavailable');
    expect(mounted.container.textContent).toContain('Pod usage: Unavailable');
  });

  test('renders supplied credit and Pod usage without exposing it to members', () => {
    const state: OrgAdminWorkspaceState = {
      ...FIXTURE_STATE,
      creditUsage: { used: FIXTURE_STATE.signupCodes[0]!.uses, limit: FIXTURE_STATE.signupCodes[0]!.maxUses },
      podUsage: { used: FIXTURE_STATE.signupCodes.length, limit: FIXTURE_STATE.members.length },
    };
    const admin = mountView(<EnterpriseAdminView viewerRole="org-admin" initialState={state} />);
    cleanups.push(admin.unmount);
    expect(admin.container.querySelector('[data-testid="admin-credit-usage"]')?.textContent).toContain('12 / 50');
    expect(admin.container.querySelector('[data-testid="admin-pod-usage"]')?.textContent).toContain('1 / 2');
    const member = mountView(<EnterpriseAdminView viewerRole="member" initialState={state} />);
    cleanups.push(member.unmount);
    expect(member.container.textContent).not.toContain('12 / 50');
    expect(member.container.textContent).not.toContain('1 / 2');
  });

  test('shows a locked approval policy and refuses to toggle it', () => {
    const locked: OrgAdminWorkspaceState = { ...FIXTURE_STATE, appApprovalRequired: true, appApprovalLocked: true };
    expect(toggleAppApprovalSetting(locked)).toBe(locked);
    const mounted = mountView(<EnterpriseAdminView viewerRole="org-admin" initialState={locked} />);
    cleanups.push(mounted.unmount);
    expect(mounted.container.querySelector('[data-testid="approval-policy-locked"]')?.textContent).toBe('Locked policy');
    expect(mounted.container.querySelector<HTMLButtonElement>('[data-testid="toggle-approval-policy"]')?.disabled).toBe(true);
    expect(mounted.container.querySelector('[data-testid="approval-policy-state"]')?.textContent).toContain('ON');
  });

  test('grants 200 to org-admin & platform-admin and supports toggling approval policy, approving publish, issuing & revoking codes', () => {
    expect(evaluateAdminAccess('platform-admin')).toMatchObject({ allowed: true, statusCode: 200 });

    const mounted = mountView(
      <EnterpriseAdminView
        viewerRole="org-admin"
        initialState={FIXTURE_STATE}
        nowIso={() => '2027-01-10T00:00:00.000Z'}
      />,
    );
    cleanups.push(mounted.unmount);

    const consoleEl = mounted.container.querySelector('[data-testid="enterprise-admin-console"]');
    expect(consoleEl?.getAttribute('data-status')).toBe('200');
    expect(mounted.container.querySelector('[data-testid="admin-storage-bar"]')?.textContent).toContain('45%');
    expect(mounted.container.querySelector('[data-testid="admin-plan-badge"]')?.textContent).toContain('2027-06-30');
    expect(mounted.container.textContent).toContain('alice@k.example');
    expect(mounted.container.textContent).toContain('bob@k.example');

    // Toggle pre-publish approval OFF -> ON
    expect(mounted.container.querySelector('[data-testid="approval-policy-state"]')?.textContent).toContain('OFF');
    act(() => {
      mounted.container.querySelector('[data-testid="toggle-approval-policy"]')?.dispatchEvent(
        new mounted.doc.defaultView!.Event('click', { bubbles: true }),
      );
    });
    expect(mounted.container.querySelector('[data-testid="approval-policy-state"]')?.textContent).toContain('ON');

    // Approve pending publish item
    act(() => {
      mounted.container.querySelector('[data-testid="approve-publish-app-booth-1"]')?.dispatchEvent(
        new mounted.doc.defaultView!.Event('click', { bubbles: true }),
      );
    });
    expect(mounted.container.querySelector('[data-testid="publish-row-app-booth-1"]')?.textContent).toContain('approved');

    // Issue a new signup code and revoke the existing one
    act(() => {
      mounted.container.querySelector('[data-testid="issue-signup-code"]')?.dispatchEvent(
        new mounted.doc.defaultView!.Event('click', { bubbles: true }),
      );
    });
    expect(mounted.container.querySelector('[data-testid="code-row-ORG-K-CODE-2"]')).not.toBeNull();

    act(() => {
      mounted.container.querySelector('[data-testid="revoke-code-K-BOOT-2027"]')?.dispatchEvent(
        new mounted.doc.defaultView!.Event('click', { bubbles: true }),
      );
    });
    expect(mounted.container.querySelector('[data-testid="code-row-K-BOOT-2027"]')?.textContent).toContain('revoked');
  });
});
