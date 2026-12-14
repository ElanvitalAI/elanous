// ENT-DAEMON-ENTERPRISE-DBPATH — the daemon's default members API (http-server defaultMembersApi) passes the member
// store's SQLite path as enterpriseDbPath, so /v1/space/home reports org storage and the org bucket routes answer.
// The scene drives the REAL daemon router (routeRequest without an injected membersApi) inside ctx.universeRoot
// (the kernel points nexusRootDir() there), and pins the edge: a configured API built on an injected store keeps
// enterprise routes off. Expected values below are independent literals.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createCrawlGraphRegistry } from '../../../crawl-capabilities/graph-registry.js';
import { createDevProxyRuntimeRef } from '../../../nexus/api/admin-dev-proxy.js';
import { routeRequest, type NexusHttpServerOpts } from '../../../nexus/api/http-server.js';
import { createEnterpriseBucketApi } from '../../../nexus/members/enterprise-bucket.js';
import { createMemberStore } from '../../../nexus/members/member-store.js';
import { createConfiguredMembersApi } from '../../../nexus/members/members-api.js';
import { defaultMembersSqlitePath } from '../../../nexus/members/org-admin-store.js';
import type { SimWorldScenario } from '../types.js';

const REDIRECT = 'https://members.example.test/v1/members/oauth/google/callback';
const COOKIE = '__Host-elanous_member_session=';
const FILE_BODY = 'hello org bucket'; // 16 bytes
const QUOTA = { maxBytes: 4096, maxFiles: 8, maxFileBytes: 1024 };

interface Captured { readonly label: string; readonly status: number | null; readonly body: unknown }

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'ENT-DAEMON-ENTERPRISE-DBPATH',
    title: 'Daemon passes enterpriseDbPath so space home storage and org bucket PUT/GET are live',
    async run(ctx) {
      const prior = process.env.GOOGLE_OAUTH_REDIRECT_URI;
      process.env.GOOGLE_OAUTH_REDIRECT_URI = REDIRECT;
      const captured: Captured[] = [];
      const store = createMemberStore();
      const proxy = createDevProxyRuntimeRef();
      // One daemon per universe: the daemon caches its members API per capability registry, so a fresh (empty)
      // registry gives this run its own defaultMembersApi bound to this universe's member store.
      const daemonOpts = { capabilityProviders: createCrawlGraphRegistry([]) } as NexusHttpServerOpts;
      const capture = async (label: string, response: Response | undefined): Promise<Captured> => {
        const text = response ? await response.text() : '';
        let body: unknown = text;
        try { body = JSON.parse(text); } catch { /* plain body */ }
        const row = { label, status: response?.status ?? null, body };
        captured.push(row);
        ctx.recorder.event('daemon.response', row as unknown as Record<string, unknown>);
        return row;
      };
      const daemon = (path: string, init?: RequestInit) => routeRequest(
        new Request(new URL(path, 'https://members.example.test'), init),
        daemonOpts, {} as never, null, proxy,
      );
      const fail = (diff: string) => ({ ok: false, reason: diff, diff });
      try {
        ctx.recorder.step('seed member and org in the daemon member store');
        const member = store.register(
          { sub: 'sim-member', email: 'sim-member@example.test', emailVerified: true, name: 'Sim Member' },
          { consents: { privacy: 'privacy-v1', terms: 'terms-v1' } },
        );
        const org = store.createOrg({ slug: 'sim-company', displayName: 'Sim Company', createdBy: 'sim' });
        store.issueOrgSignupCode({ orgId: org.id, code: 'JOIN-SIM-COMPANY', maxUses: 1 });
        const bucketAdmin = createEnterpriseBucketApi({ dbPath: defaultMembersSqlitePath(), memberStore: store });
        try { bucketAdmin.setOrgQuota(org.id, QUOTA); } finally { bucketAdmin.close(); }
        const headers = { cookie: COOKIE + member.session.token };

        ctx.recorder.step('join org by code through the daemon');
        const joined = await capture('org-code', await daemon('/v1/members/org-code', {
          method: 'POST', headers: { ...headers, 'content-type': 'application/json' },
          body: JSON.stringify({ code: 'JOIN-SIM-COMPANY', consentAdminVisibility: true }),
        }));
        if (joined.status !== 200 || (joined.body as { outcome?: string }).outcome !== 'joined')
          return fail(`org-code: expected 200 joined, observed ${joined.status} ${JSON.stringify(joined.body)}`);

        ctx.recorder.step('space home before upload');
        const home0 = await capture('space-home-before', await daemon('/v1/space/home', { headers }));
        const org0 = (home0.body as { spaces?: Array<{ slug: string; storage: unknown }> }).spaces?.find(s => s.slug === 'sim-company');
        if (home0.status !== 200 || JSON.stringify(org0?.storage) !== JSON.stringify({ usedBytes: 0, limitBytes: 4096 }))
          return fail(`space home: expected 200 storage {"usedBytes":0,"limitBytes":4096}, observed ${home0.status} ${JSON.stringify(org0?.storage)}`);

        ctx.recorder.step('bucket PUT');
        const put = await capture('bucket-put', await daemon('/v1/orgs/sim-company/bucket/files/docs/hello.txt', {
          // A browser write carries its Origin; the API origin is an allowed write origin (CSRF guard stays on).
          method: 'PUT', headers: { ...headers, origin: 'https://members.example.test' }, body: FILE_BODY,
        }));
        if (put.status !== 201) return fail(`bucket PUT: expected 201, observed ${put.status} ${JSON.stringify(put.body)}`);

        ctx.recorder.step('bucket GET');
        const get = await capture('bucket-get', await daemon('/v1/orgs/sim-company/bucket/files/docs/hello.txt', { headers }));
        if (get.status !== 200 || get.body !== 'hello org bucket')
          return fail(`bucket GET: expected 200 "hello org bucket", observed ${get.status} ${JSON.stringify(get.body)}`);

        ctx.recorder.step('org market GET');
        const market = await capture('market-index', await daemon('/v1/orgs/sim-company/market/index.json', { headers }));
        if (market.status !== 200) return fail(`org market GET: expected 200, observed ${market.status} ${JSON.stringify(market.body)}`);

        ctx.recorder.step('space home after upload');
        const home1 = await capture('space-home-after', await daemon('/v1/space/home', { headers }));
        const org1 = (home1.body as { spaces?: Array<{ slug: string; storage: unknown }> }).spaces?.find(s => s.slug === 'sim-company');
        if (home1.status !== 200 || JSON.stringify(org1?.storage) !== JSON.stringify({ usedBytes: 16, limitBytes: 4096 }))
          return fail(`space home after PUT: expected storage {"usedBytes":16,"limitBytes":4096}, observed ${home1.status} ${JSON.stringify(org1?.storage)}`);

        ctx.recorder.step('edge: injected test store keeps enterprise routes off');
        const injected = createConfiguredMembersApi({ store, google: { redirectUri: REDIRECT } as never });
        if (!injected) return fail('edge: configured API unavailable with GOOGLE_OAUTH_REDIRECT_URI set');
        const offHome = await capture('injected-space-home', await injected.handle(new Request('https://members.example.test/v1/space/home', { headers }), 'sim'));
        const offOrg = (offHome.body as { spaces?: Array<{ slug: string; storage: unknown }> }).spaces?.find(s => s.slug === 'sim-company');
        const offBucket = await injected.handle(new Request('https://members.example.test/v1/orgs/sim-company/bucket/files/docs/hello.txt', { headers }), 'sim');
        captured.push({ label: 'injected-bucket-get', status: offBucket?.status ?? null, body: offBucket ? await offBucket.text() : null });
        if (offHome.status !== 200 || offOrg?.storage !== null || offBucket !== undefined)
          return fail(`edge: expected injected-store storage null and bucket unrouted, observed storage ${JSON.stringify(offOrg?.storage)} bucket ${offBucket?.status}`);

        writeFileSync(join(ctx.universeRoot, 'daemon-responses.json'), JSON.stringify(captured, null, 2));
        ctx.recorder.event('done-when', {
          spaceHomeStorage: { usedBytes: 16, limitBytes: 4096 }, bucketPut: 201, bucketGet: 200, marketGet: 200, injectedStoreRoutes: 'off',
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
