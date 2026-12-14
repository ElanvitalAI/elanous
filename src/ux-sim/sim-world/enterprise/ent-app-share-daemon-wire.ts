// ENT-APP-SHARE-DAEMON-WIRE — enterprise app sharing is served by the daemon itself: routeRequest without an injected
// membersApi (http-server defaultMembersApi → createConfiguredMembersApi on the daemon's member store) inside
// ctx.universeRoot (the kernel points nexusRootDir() there). Members join by org code; only the app-slot owner may
// share; a colleague opens and lists it; outsiders, anonymous callers and cross-site writes are refused.
// Expected values below are independent literals. No shadow mode.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createCrawlGraphRegistry } from '../../../crawl-capabilities/graph-registry.js';
import { createDevProxyRuntimeRef } from '../../../nexus/api/admin-dev-proxy.js';
import { routeRequest, type NexusHttpServerOpts } from '../../../nexus/api/http-server.js';
import { createMemberStore } from '../../../nexus/members/member-store.js';
import type { SimWorldScenario } from '../types.js';

const API = 'https://members.example.test';
const REDIRECT = `${API}/v1/members/oauth/google/callback`;
const COOKIE = '__Host-elanous_member_session=';
const SHARE_BODY = { title: 'K Demo', appUrl: 'https://k-demo--sim-owner.elanous.app/' };

interface Captured { readonly label: string; readonly status: number | null; readonly body: unknown }

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'ENT-APP-SHARE-DAEMON-WIRE',
    title: 'Enterprise app sharing through the daemon members API (owner-gated, colleague opens, outsider refused)',
    async run(ctx) {
      const prior = process.env.GOOGLE_OAUTH_REDIRECT_URI;
      process.env.GOOGLE_OAUTH_REDIRECT_URI = REDIRECT;
      const captured: Captured[] = [];
      const store = createMemberStore();
      const proxy = createDevProxyRuntimeRef();
      // A fresh capability registry key gives this run its own daemon members API bound to this universe.
      const daemonOpts = { capabilityProviders: createCrawlGraphRegistry([]) } as NexusHttpServerOpts;
      const daemon = async (label: string, path: string, token: string | null, init: RequestInit = {}): Promise<Captured> => {
        const response = await routeRequest(new Request(new URL(path, API), {
          ...init,
          headers: { ...(token ? { cookie: COOKIE + token } : {}), ...((init.headers as Record<string, string>) ?? {}) },
        }), daemonOpts, {} as never, null, proxy);
        const text = response ? await response.text() : '';
        let body: unknown = text;
        try { body = JSON.parse(text); } catch { /* plain body */ }
        const row = { label, status: response?.status ?? null, body };
        captured.push(row);
        ctx.recorder.event('daemon.response', row as unknown as Record<string, unknown>);
        return row;
      };
      const share = (label: string, token: string, origin: string) => daemon(label, '/v1/orgs/k-sim/apps/k-demo/share', token, {
        method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify(SHARE_BODY),
      });
      const fail = (diff: string) => ({ ok: false, reason: diff, diff });
      try {
        ctx.recorder.step('org + signup code; two members join by code, one outsider does not');
        const org = store.createOrg({ slug: 'k-sim', displayName: 'K Sim', createdBy: 'sim', plan: 'enterprise-trial', trialEndsAt: '2099-01-01T00:00:00.000Z' });
        store.issueOrgSignupCode({ orgId: org.id, code: 'K-SIM-JOIN', maxUses: 5 });
        const join_ = (name: string, orgCode?: string) => store.register(
          { sub: `sim-${name}`, email: `${name}@example.test`, emailVerified: true, name },
          { consents: { privacy: 'privacy-v1', terms: 'terms-v1' }, ...(orgCode ? { orgCode } : {}) },
        );
        const owner = join_('sim-owner', 'K-SIM-JOIN');
        const colleague = join_('sim-colleague', 'K-SIM-JOIN');
        const outsider = join_('sim-outsider');
        if (owner.orgMembership?.orgId !== org.id || colleague.orgMembership?.orgId !== org.id)
          return fail('signup by org code did not create org memberships');
        store.provisionPlan({ plan: 'sim-two-apps', entitlements: { 'apps.max': 2 } });
        store.assignPlan(owner.id, 'sim-two-apps');
        const slot = store.createAppSlotForMember(owner.id, undefined, { appSlug: 'k-demo' });
        if (slot.outcome !== 'created') return fail(`app slot: expected created, observed ${slot.outcome}`);

        ctx.recorder.step('space home lists the org for a code member');
        const home = await daemon('space-home', '/v1/space/home', colleague.session.token);
        const orgSpace = (home.body as { spaces?: Array<{ slug: string; role?: string }> }).spaces?.find(s => s.slug === 'k-sim');
        if (home.status !== 200 || orgSpace?.role !== 'member')
          return fail(`space home: expected 200 with k-sim role member, observed ${home.status} ${JSON.stringify(home.body)}`);

        ctx.recorder.step('share refusals: cross-site origin, non-owner');
        const crossSite = await share('share-cross-site', owner.session.token, 'https://evil.example.test');
        if (crossSite.status !== 403) return fail(`cross-site share: expected 403, observed ${crossSite.status}`);
        const nonOwner = await share('share-non-owner', colleague.session.token, API);
        if (nonOwner.status !== 403 || (nonOwner.body as { error?: string }).error !== 'app-owner-required')
          return fail(`non-owner share: expected 403 app-owner-required, observed ${nonOwner.status} ${JSON.stringify(nonOwner.body)}`);

        ctx.recorder.step('owner shares once');
        const shared = await share('share-owner', owner.session.token, API);
        if (shared.status !== 200 || (shared.body as { shared?: boolean }).shared !== true)
          return fail(`owner share: expected 200 shared, observed ${shared.status} ${JSON.stringify(shared.body)}`);

        ctx.recorder.step('colleague opens and lists; outsider and anonymous refused');
        const access = await daemon('colleague-access', '/v1/orgs/k-sim/apps/k-demo/access', colleague.session.token);
        if (access.status !== 200 || (access.body as { accessKind?: string }).accessKind !== 'org-member')
          return fail(`colleague access: expected 200 org-member, observed ${access.status} ${JSON.stringify(access.body)}`);
        const gate = await daemon('colleague-gate', '/v1/members/org-app-access?appSlug=k-demo', colleague.session.token);
        if (gate.status !== 200) return fail(`colleague gate: expected 200, observed ${gate.status}`);
        const apps = await daemon('colleague-space-apps', '/v1/space/apps', colleague.session.token);
        const listed = (apps.body as { orgSharedApps?: Array<{ appSlug: string }> }).orgSharedApps?.map(a => a.appSlug);
        if (apps.status !== 200 || JSON.stringify(listed) !== JSON.stringify(['k-demo']))
          return fail(`space apps: expected ["k-demo"], observed ${apps.status} ${JSON.stringify(listed)}`);
        const outsiderGate = await daemon('outsider-gate', '/v1/members/org-app-access?appSlug=k-demo', outsider.session.token);
        const outsiderAccess = await daemon('outsider-access', '/v1/orgs/k-sim/apps/k-demo/access', outsider.session.token);
        const anonymous = await daemon('anonymous-access', '/v1/orgs/k-sim/apps/k-demo/access', null);
        if (outsiderGate.status !== 401 || outsiderAccess.status !== 401 || anonymous.status !== 401)
          return fail(`refusals: expected 401/401/401, observed ${outsiderGate.status}/${outsiderAccess.status}/${anonymous.status}`);

        writeFileSync(join(ctx.universeRoot, 'daemon-responses.json'), JSON.stringify(captured, null, 2));
        ctx.recorder.event('done-when', {
          ownerShare: 200, crossSite: 403, nonOwner: 403, colleagueAccess: 200, spaceApps: ['k-demo'], outsider: 401, anonymous: 401,
        });
        return { ok: true };
      } finally {
        store.close();
        if (prior === undefined) delete process.env.GOOGLE_OAUTH_REDIRECT_URI;
        else process.env.GOOGLE_OAUTH_REDIRECT_URI = prior;
      }
    },
  },
];
