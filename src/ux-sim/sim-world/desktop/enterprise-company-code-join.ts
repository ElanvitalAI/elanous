import { Database } from 'bun:sqlite';
import { join } from 'node:path';
import { writeFileSync } from 'node:fs';
import { desktopMenuRoutes, isDesktopAppUrl } from '../../../../apps/desktop/src/menu-routes.js';
import { confirmCompanyJoin, writeCompanyJoin } from '../../../../apps/pwa/src/lib/company-space-join.js';
import { createDevProxyRuntimeRef } from '../../../nexus/api/admin-dev-proxy.js';
import { routeRequest, type NexusHttpServerOpts } from '../../../nexus/api/http-server.js';
import { COMPANY_SPACE_JOIN_PATH, MEMBER_ORG_CODE_PATH } from '../../../nexus/api/rest-route-paths.js';
import { createMemberStore } from '../../../nexus/members/member-store.js';
import { createMembersApi } from '../../../nexus/members/members-api.js';
import type { SimWorldScenario } from '../types.js';

const memberOrigin = 'https://members.example.test';
const daemonOrigin = 'http://127.0.0.1';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'enterprise-company-code-join',
  title: 'Desktop company code verifies stored membership and displays company context',
  async run(ctx) {
    const route = desktopMenuRoutes({ showBeta: false }).find(item => item.label === 'Space');
    if (!route || route.path !== '/app/space' || !isDesktopAppUrl(daemonOrigin, new URL(route.path, daemonOrigin).href)) {
      return { ok: false, diff: 'Expected /app/space in the default desktop window' };
    }

    const dbPath = join(ctx.universeRoot, 'company-join.sqlite');
    const store = createMemberStore({ path: dbPath });
    const db = new Database(dbPath);
    const sessionFile = join(ctx.universeRoot, 'member-session.json');
    const originalSessionFile = process.env.ELANOUS_MEMBER_SESSION_FILE;
    const originalFetch = globalThis.fetch;
    process.env.ELANOUS_MEMBER_SESSION_FILE = sessionFile;
    try {
      const org = store.createOrg({ slug: 'customer-c', displayName: 'Customer C', createdBy: 'platform-owner' });
      const other = store.createOrg({ slug: 'other-company', displayName: 'Other Company', createdBy: 'platform-owner' });
      const code = 'JOIN-CUSTOMER-C';
      store.issueOrgSignupCode({ orgId: org.id, code });
      store.issueOrgSignupCode({ orgId: other.id, code: 'JOIN-OTHER-COMPANY' });
      const membersApi = createMembersApi({
        store, google: { redirectUri: `${memberOrigin}/v1/members/oauth/google/callback` } as never,
        successRedirectUri: `${memberOrigin}/members/`,
      });
      const opts = { membersApi, metaApi: {} } as NexusHttpServerOpts;
      const peer = { requestIP: () => ({ address: new URL(daemonOrigin).hostname }) } as never;
      const dispatch = (request: Request) => routeRequest(request, opts, peer, null, createDevProxyRuntimeRef());
      if ((await dispatch(new Request(new URL(COMPANY_SPACE_JOIN_PATH, daemonOrigin))))?.status !== 401) {
        return { ok: false, diff: 'Expected the local join bridge to deny unauthenticated requests' };
      }

      const listOrgs = store.listOrgsForMember.bind(store);
      for (const mode of ['pass', 'write-failure', 'read-failure', 'empty', 'wrong'] as const) {
        const member = store.register(
          { sub: mode, email: `${mode}@example.test`, emailVerified: true, name: 'Company User' },
          { consents: { privacy: 'v1', terms: 'v1' } },
        );
        const slot = store.ensureNativeAppSlotForMember(member.id);
        if (!slot) return { ok: false, diff: 'Fixture could not create a native member session' };
        const { sessionToken, expiresAt } = store.issueMemberConnectSession!(member.id, slot.appId);
        writeFileSync(sessionFile, JSON.stringify({
          nexusUrl: memberOrigin, sessionToken, expiresAt,
        }), { mode: 0o600 });
        const useCount = () => store.listOrgSignupCodes(org.id)[0]?.uses;
        const before = useCount();
        const methods: string[] = [];
        if (mode === 'write-failure') {
          db.exec(`CREATE TRIGGER fail_membership_write BEFORE INSERT ON org_memberships
            BEGIN SELECT RAISE(ABORT, 'simulated company membership write failure'); END`);
        }
        if (mode === 'read-failure') {
          store.listOrgsForMember = () => { throw new Error('simulated membership read failure'); };
        }
        globalThis.fetch = (async (url: URL, init: RequestInit) => {
          if (url.pathname !== MEMBER_ORG_CODE_PATH || url.origin !== memberOrigin) throw new Error('Unexpected upstream URL');
          const response = await dispatch(new Request(url, init));
          if (!response) throw new Error('Member route did not answer');
          return response;
        }) as typeof fetch;
        const client = {
          async fetchResponse(path: string, init?: RequestInit) {
            methods.push(init?.method ?? 'GET');
            const headers = new Headers(init?.headers);
            headers.set('sec-fetch-site', 'same-origin');
            const response = await dispatch(new Request(new URL(path, daemonOrigin), { ...init, headers }));
            if (!response) throw new Error('Desktop route did not answer');
            return response;
          },
        };
        let status: string;
        let space: Awaited<ReturnType<typeof confirmCompanyJoin>> = null;
        try {
          const write = await writeCompanyJoin(client, mode === 'empty' ? ' ' : mode === 'wrong' ? 'WRONG-CODE' : code);
          status = write.status;
          if (write.status === 'joined') {
            space = await confirmCompanyJoin(client, write.receipt);
            status = space ? 'confirmed' : 'cannot confirm';
          }
        } finally {
          globalThis.fetch = originalFetch;
          if (mode === 'write-failure') db.exec('DROP TRIGGER fail_membership_write');
          store.listOrgsForMember = listOrgs;
        }

        const saved = listOrgs(member.id);
        const wrote = mode === 'pass' || mode === 'read-failure';
        const expected = { pass: 'confirmed', 'write-failure': 'failed', 'read-failure': 'cannot confirm', empty: 'empty', wrong: 'invalid' }[mode];
        const expectedMethods = wrote ? 'POST,GET' : mode === 'empty' ? '' : 'POST';
        ctx.recorder.event('desktop.company-space-join', { mode, status, methods, role: space?.role, company: space?.displayName });
        if (status !== expected || methods.join(',') !== expectedMethods ||
            saved.length !== Number(wrote) || (wrote && (saved[0]?.orgId !== org.id || saved[0]?.role !== 'member')) ||
            (before ?? 0) + Number(wrote) !== useCount() || store.listOrgSignupCodes(other.id)[0]?.uses !== 0 ||
            (mode === 'pass' ? !(space?.id === org.id && space.displayName === org.displayName && space.role === 'member') : space !== null)) {
          return { ok: false, reason: `${mode}: unexpected membership, result, or request sequence`,
            diff: JSON.stringify({ status, methods, role: saved[0]?.role, space }) };
        }
      }
      return { ok: true };
    } finally {
      if (originalSessionFile === undefined) delete process.env.ELANOUS_MEMBER_SESSION_FILE;
      else process.env.ELANOUS_MEMBER_SESSION_FILE = originalSessionFile;
      globalThis.fetch = originalFetch;
      db.close();
      store.close();
    }
  },
}];
