import { createRequire } from 'node:module';
import { join } from 'node:path';
import { parseHTML } from 'linkedom';
import { createMemberStore } from '../../../nexus/members/member-store.js';
import { createOrgAdminStore, PLATFORM_ADMIN_EMAIL_ENV, PLATFORM_ADMIN_HASH_ENV, sha256Email } from '../../../nexus/members/org-admin-store.js';
import { simCli } from '../../in-process-cli.js';
import { toggleAppApprovalSetting, type OrgAdminWorkspaceState } from '../../../../apps/pwa/src/app/space/admin/admin-ui-model.js';
import type { SimWorldScenario } from '../types.js';

const requirePwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));
const React = requirePwa('react') as {
  createElement(type: unknown, props: Record<string, unknown>): unknown;
  act(action: () => void): void;
};
const { createRoot } = requirePwa('react-dom/client') as {
  createRoot(element: Element): { render(node: unknown): void; unmount(): void };
};
const OWNER = 'platform-owner@elanous.invalid'; // Source: src/cli/members-org-cli.sim.test.ts synthetic owner.
const EMAIL = 'alice@client-k.invalid'; // Source: src/cli/members-org-cli.sim.test.ts synthetic member.

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ENT-ADMIN-CONSOLE',
  title: 'Enterprise admin view renders an isolated organization and usage',
  async run(ctx) {
    const root = ctx.universeRoot;
    const db = join(root, 'members.sqlite');
    const env = { [PLATFORM_ADMIN_EMAIL_ENV]: OWNER, [PLATFORM_ADMIN_HASH_ENV]: sha256Email(OWNER) };
    const run = (args: string[]) => simCli(['--test', '--config-dir', root, 'members', 'org', ...args, '--db', db, '--json'], {
      mode: 'spawn', stateRoot: root, configRoot: root, env, allowPaths: [['members', 'org']],
    });
    const members = createMemberStore({ path: db, reservedJoosungGoogleEmailSha256: sha256Email(OWNER) });
    const member = members.register(
      { sub: 'sub-alice', email: EMAIL, emailVerified: true, name: 'Alice Kim' },
      { consents: { terms: 'v1', privacy: 'v1' } }, '2026-12-01T08:00:00.000Z', false,
    );
    members.close();
    const created = await run(['create', '--slug', 'client-k', '--name', 'Client K']);
    if (created.exitCode !== 0) return { ok: false, reason: 'org-cli', diff: created.stderr || created.stdout };
    const redemptionStore = createMemberStore({ path: db, reservedJoosungGoogleEmailSha256: sha256Email(OWNER) });
    redemptionStore.issueOrgSignupCode({ orgId: 'client-k', code: 'CLIENTK-2027', maxUses: 50 }); // Source: src/cli/members-org-cli.sim.test.ts.
    const redemption = redemptionStore.redeemOrgSignupCode(member.id, 'CLIENTK-2027');
    redemptionStore.close();
    if (redemption.outcome !== 'joined') return { ok: false, reason: 'org-redemption', diff: JSON.stringify(redemption) };
    const promoted = await run(['admin', 'add', 'client-k', member.id]);
    if (promoted.exitCode !== 0) return { ok: false, reason: 'org-cli', diff: promoted.stderr || promoted.stdout };
    const store = createOrgAdminStore({ path: db });
    try {
      const org = store.getOrg('client-k');
      if (!org) return { ok: false, reason: 'org-missing', diff: 'CLI-created organization missing' };
      const ledger = createMemberStore({ path: db, reservedJoosungGoogleEmailSha256: sha256Email(OWNER) });
      const codes = ledger.listOrgSignupCodes(org.id);
      ledger.close();
      const seats = store.listMembers(org.id);
      const state: OrgAdminWorkspaceState = {
        orgId: org.id, orgName: org.displayName, plan: org.plan, trialEndsAt: org.trialEndsAt,
        inGrace: false, bucketUsedBytes: 0, bucketQuotaBytes: 0,
        creditUsage: { used: 12, limit: 50 }, // Source: apps/pwa/src/app/space/admin/page.test.tsx signup code fixture.
        podUsage: { used: 1, limit: 2 }, // Source: apps/pwa/src/app/space/admin/page.test.tsx fixture counts.
        appApprovalRequired: true, appApprovalLocked: true,
        members: seats.map(row => ({ memberId: row.memberId, name: row.memberName ?? '', email: row.memberEmail ?? '', role: row.role, joinedAt: row.joinedAt, status: row.leftAt ? 'offboarded' : 'active' })),
        signupCodes: codes.map(row => ({ code: row.code, startsAt: row.startsAt ?? '', endsAt: row.endsAt ?? '', uses: row.uses, maxUses: row.maxUses ?? 0, revokedAt: row.revokedAt })),
        pendingPublishes: [],
      };
      const viewModule = '../../../../apps/pwa/src/app/space/admin/EnterpriseAdminView.tsx';
      const { EnterpriseAdminView } = await import(viewModule) as { EnterpriseAdminView: unknown };
      const { window, document } = parseHTML('<!doctype html><html><body><div id="root"></div></body></html>');
      const globals = { window, document, navigator: window.navigator, IS_REACT_ACT_ENVIRONMENT: true };
      const originals = Object.getOwnPropertyDescriptors(globalThis);
      for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
      const container = document.getElementById('root')! as unknown as HTMLElement;
      const root = createRoot(container);
      try {
        const render = (role: string, initialState: OrgAdminWorkspaceState) => React.act(() => {
          root.render(React.createElement(EnterpriseAdminView, { viewerRole: role, initialState, key: role + String(initialState.appApprovalLocked) }));
        });
        render('org-admin', state);
        const text = container.textContent ?? '';
        const toggle = container.querySelector<HTMLButtonElement>('[data-testid="toggle-approval-policy"]');
        const evidence = {
          seat: text.includes(EMAIL), code: text.includes('CLIENTK-2027 (1/50)'),
          credit: text.includes('Credit usage: 12 / 50'), pod: text.includes('Pod usage: 1 / 2'),
          locked: text.includes('Locked policy') && toggle?.disabled === true && toggleAppApprovalSetting(state) === state,
          applied: false, denied: false,
        };
        render('org-admin', { ...state, appApprovalLocked: false });
        React.act(() => container.querySelector('[data-testid="toggle-approval-policy"]')?.dispatchEvent(new window.Event('click', { bubbles: true })));
        evidence.applied = (container.querySelector('[data-testid="approval-policy-state"]')?.textContent ?? '').includes('OFF');
        render('member', state);
        const denied = container.textContent ?? '';
        evidence.denied = !denied.includes(EMAIL) && !denied.includes('CLIENTK-2027') && denied.includes('403');
        ctx.recorder.event('pwa.ent-admin-console', evidence);
        return Object.values(evidence).every(Boolean) ? { ok: true } : { ok: false, reason: 'render-mismatch', diff: JSON.stringify(evidence) };
      } finally {
        React.act(() => root.unmount());
        for (const key of Object.keys(globals)) {
          if (originals[key]) Object.defineProperty(globalThis, key, originals[key]);
          else Reflect.deleteProperty(globalThis, key);
        }
      }
    } finally {
      store.close();
    }
  },
}];
