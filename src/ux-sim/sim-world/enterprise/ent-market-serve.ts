// ENT-MARKET-SERVE — per-org signed market index API, 403 cross-org isolation, and internalMarkets auto-sync.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { verifyIndex } from '../../../market/signed-index.js';
import { createDevProxyRuntimeRef } from '../../../nexus/api/admin-dev-proxy.js';
import { routeRequest, type NexusHttpServerOpts } from '../../../nexus/api/http-server.js';
import { createOrgMarketApi } from '../../../nexus/members/org-market-api.js';
import { createOrgMarketStore } from '../../../nexus/members/org-market-store.js';
import {
  refreshInternalMarketsFromMemberServer,
  syncInternalMarketsFromMemberships,
} from '../../../plugins/install/internal-markets-sync.js';
import { ensureInternalMarketIndex } from '../../../plugins/install/market-fetch.js';
import { SIMKIT_ENV, simkitPorts } from '../../simkit/isolation.js';
import { SIMKIT_METRIC_EVENT } from '../../simkit/receipt.js';
import type { SimWorldScenario } from '../types.js';

const sha256 = (text: string): string => createHash('sha256').update(text).digest('hex');

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'ENT-MARKET-SERVE',
    title: 'Company-scoped signed market index API, 403 isolation, and internalMarkets auto-sync',
    async run(ctx) {
      if (process.env[SIMKIT_ENV.portBase] !== undefined) {
        const ports = simkitPorts();
        const configDir = process.env[SIMKIT_ENV.configDir];
        if (ports.length === 0 || new Set(ports).size !== ports.length) {
          return { ok: false, reason: 'isolation', diff: 'isolation: empty or duplicate simkit port block' };
        }
        if (!configDir || !existsSync(configDir)) {
          return { ok: false, reason: 'isolation', diff: 'isolation: missing simkit config dir' };
        }
        ctx.recorder.event(SIMKIT_METRIC_EVENT, { isolated: 1 });
      }

      const dbPath = join(ctx.universeRoot, 'members.sqlite');
      const configPath = join(ctx.universeRoot, 'config.json');
      const marketDir = join(ctx.universeRoot, 'markets');
      const clock = () => new Date('2026-12-01T00:00:00.000Z');
      const store = createOrgMarketStore({ dbPath, now: clock });

      try {
        const acme = store.ensureOrg({ slug: 'acme-corp', name: 'Acme Corp' });
        const beta = store.ensureOrg({ slug: 'beta-labs', name: 'Beta Labs' });

        store.addMembership(acme.id, 'member-alice', 'member');
        store.addMembership(beta.id, 'member-bob', 'member');

        store.publishItem({
          orgId: acme.id,
          kind: 'plugin',
          name: 'acme-briefing-helper',
          version: '1.0.0',
          description: 'Internal briefing plugin for Acme Corp',
          category: 'workflow',
          capabilities: ['store', 'extract'],
          artifact: {
            sha256: sha256('acme-briefing-helper-1.0.0'),
            bytes: 2048,
            key: 'market/acme-briefing-helper-1.0.0.tgz',
          },
          createdBy: 'member-alice',
        });
        store.publishItem({
          orgId: acme.id,
          kind: 'knowledge-pack',
          name: 'acme-style-guide',
          version: '1.2.0',
          description: 'Internal design standards',
          artifact: {
            sha256: sha256('acme-style-guide-1.2.0'),
            bytes: 1024,
            key: 'market/acme-style-guide-1.2.0.tgz',
          },
          createdBy: 'member-alice',
        });
        store.publishItem({
          orgId: beta.id,
          kind: 'plugin',
          name: 'beta-qa-runner',
          version: '0.5.0',
          description: 'Internal QA plugin for Beta Labs',
          capabilities: ['test'],
          artifact: {
            sha256: sha256('beta-qa-runner-0.5.0'),
            bytes: 4096,
            key: 'market/beta-qa-runner-0.5.0.tgz',
          },
          createdBy: 'member-bob',
        });

        const sessions = new Map<string, string>([
          ['sess-alice', 'member-alice'],
          ['sess-bob', 'member-bob'],
          ['sess-carol', 'member-carol'],
        ]);

        const orgMarketApi = createOrgMarketApi({
          store,
          publicOrigin: 'https://members.elanous.test',
          authenticateMember: (request) => {
            const auth = request.headers.get('authorization') ?? '';
            const token = /^Bearer\s+(\S+)$/i.exec(auth)?.[1];
            if (!token) return null;
            const memberId = sessions.get(token);
            return memberId ? { memberId } : null;
          },
        });

        const route = async (request: Request): Promise<Response> =>
          (await routeRequest(
            request,
            { orgMarketApi } as NexusHttpServerOpts,
            {} as never,
            null,
            createDevProxyRuntimeRef(),
          )) ?? new Response('not found', { status: 404 });

        // 1. Session & Ed25519 signature validation.
        ctx.recorder.step('session-and-signature');
        for (const path of [
          '/v1/orgs/acme-corp/market/index.json',
          '/v1/orgs/acme-corp/market/marketplace.json',
          '/v1/orgs/acme-corp/market/index.sig',
          '/v1/members/me/markets',
        ]) {
          const unauth = await route(new Request(`https://members.elanous.test${path}`));
          if (unauth.status !== 401) {
            return {
              ok: false,
              reason: 'session-validation',
              diff: `unauthenticated ${path}: expected 401, got ${unauth.status}`,
            };
          }
        }

        const invalidSession = await route(
          new Request('https://members.elanous.test/v1/orgs/acme-corp/market/index.json', {
            headers: { authorization: 'Bearer sess-invalid' },
          }),
        );
        if (invalidSession.status !== 401) {
          return {
            ok: false,
            reason: 'session-validation',
            diff: `invalid session: expected 401, got ${invalidSession.status}`,
          };
        }

        const indexRes = await route(
          new Request('https://members.elanous.test/v1/orgs/acme-corp/market/index.json', {
            headers: { authorization: 'Bearer sess-alice' },
          }),
        );
        const rawIndexText = await indexRes.text();
        if (indexRes.status !== 200 || indexRes.headers.get('cache-control') !== 'no-store' || rawIndexText.includes('PRIVATE KEY')) {
          return {
            ok: false,
            reason: 'index-response',
            diff: `index.json: status=${indexRes.status}, cache=${indexRes.headers.get('cache-control')}, leakedKey=${rawIndexText.includes('PRIVATE KEY')}`,
          };
        }
        const indexBody = JSON.parse(rawIndexText) as {
          orgId: string;
          orgSlug: string;
          marketName: string;
          sequence: number;
          keyId: string;
          marketplaceJson: string;
          signature: string;
          trustedKeys: Array<{ keyId: string; publicKey: string }>;
        };
        if (indexBody.orgSlug !== 'acme-corp' || indexBody.marketName !== 'org-acme-corp' || indexBody.sequence !== 3) {
          return {
            ok: false,
            reason: 'index-metadata',
            diff: `unexpected index metadata: ${JSON.stringify({ orgSlug: indexBody.orgSlug, marketName: indexBody.marketName, sequence: indexBody.sequence })}`,
          };
        }

        const verified = verifyIndex({
          marketplaceBytes: new TextEncoder().encode(indexBody.marketplaceJson),
          signatureText: indexBody.signature,
          trustedKeys: indexBody.trustedKeys,
        });
        if (!verified.ok || verified.keyId !== indexBody.keyId) {
          return {
            ok: false,
            reason: 'signature-validation',
            diff: `verifyIndex failed: ${JSON.stringify(verified)}`,
          };
        }
        if (
          JSON.stringify(verified.index.plugins.map((p) => p.name)) !== JSON.stringify(['acme-briefing-helper']) ||
          verified.index.knowledgePacks?.[0]?.name !== 'acme-style-guide' ||
          verified.index.knowledgePacks?.[0]?.visibility !== 'internal' ||
          verified.index.knowledgePacks?.[0]?.enterpriseId !== acme.id
        ) {
          return {
            ok: false,
            reason: 'index-contents',
            diff: `unexpected verified index contents: ${JSON.stringify(verified.index)}`,
          };
        }

        const tampered = verifyIndex({
          marketplaceBytes: new TextEncoder().encode(indexBody.marketplaceJson.replace('acme-briefing-helper', 'tampered-plugin')),
          signatureText: indexBody.signature,
          trustedKeys: indexBody.trustedKeys,
        });
        const betaKey = store.ensureOrgKey(beta.id);
        const crossKey = verifyIndex({
          marketplaceBytes: new TextEncoder().encode(indexBody.marketplaceJson),
          signatureText: indexBody.signature,
          trustedKeys: [betaKey],
        });
        if (tampered.ok || tampered.reason !== 'bad-signature' || crossKey.ok || crossKey.reason !== 'unknown-key') {
          return {
            ok: false,
            reason: 'signature-rejection',
            diff: `expected bad-signature & unknown-key, got tampered=${JSON.stringify(tampered)} crossKey=${JSON.stringify(crossKey)}`,
          };
        }
        ctx.recorder.event('ent-market-serve.signed', {
          orgSlug: indexBody.orgSlug,
          sequence: indexBody.sequence,
          verifiedOk: verified.ok,
          tamperedReason: tampered.reason,
          crossKeyReason: crossKey.reason,
        });

        // 2. Cross-company / non-member / unknown-org / departed member -> HTTP 403.
        ctx.recorder.step('cross-org-403');
        for (const resource of ['index.json', 'marketplace.json', 'index.sig']) {
          const crossOrg = await route(
            new Request(`https://members.elanous.test/v1/orgs/acme-corp/market/${resource}`, {
              headers: { authorization: 'Bearer sess-bob' },
            }),
          );
          const errBody = await crossOrg.json().catch(() => null) as { error?: string } | null;
          if (crossOrg.status !== 403 || errBody?.error !== 'forbidden-org-market') {
            return {
              ok: false,
              reason: 'cross-org-403',
              diff: `bob accessing acme ${resource}: expected 403 forbidden-org-market, got ${crossOrg.status} ${JSON.stringify(errBody)}`,
            };
          }
        }

        const nonMember = await route(
          new Request('https://members.elanous.test/v1/orgs/acme-corp/market/index.json', {
            headers: { authorization: 'Bearer sess-carol' },
          }),
        );
        const unknownOrg = await route(
          new Request('https://members.elanous.test/v1/orgs/nonexistent-corp/market/index.json', {
            headers: { authorization: 'Bearer sess-alice' },
          }),
        );
        if (nonMember.status !== 403 || unknownOrg.status !== 403) {
          return {
            ok: false,
            reason: 'cross-org-403',
            diff: `expected 403 for non-member (${nonMember.status}) and unknown org (${unknownOrg.status})`,
          };
        }
        ctx.recorder.event('ent-market-serve.isolation-403', {
          crossOrgStatus: 403,
          nonMemberStatus: nonMember.status,
          unknownOrgStatus: unknownOrg.status,
        });

        // 3. Automatic internalMarkets inclusion & reconciliation.
        ctx.recorder.step('internal-markets-auto');
        writeFileSync(
          configPath,
          JSON.stringify(
            {
              theme: 'dark',
              market: {
                markets: [{ name: 'partner', url: 'https://partner.example.test/market/' }],
                internalMarkets: [
                  {
                    name: 'manual-lab',
                    url: 'https://manual.example.test/market/',
                    enterpriseIds: ['manual-tenant'],
                    trustedKeys: [{ keyId: betaKey.keyId, publicKey: betaKey.publicKey }],
                  },
                ],
              },
            },
            null,
            2,
          ),
        );

        const authedFetcher = (token: string): typeof fetch =>
          (async (input: RequestInfo | URL, init?: RequestInit) => {
            const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
            const headers = new Headers(init?.headers);
            headers.set('authorization', `Bearer ${token}`);
            return route(new Request(url, { method: init?.method ?? 'GET', headers }));
          }) as typeof fetch;

        const syncJoin = await refreshInternalMarketsFromMemberServer({
          serverOrigin: 'https://members.elanous.test',
          configPath,
          fetcher: authedFetcher('sess-alice'),
        });
        const savedAfterJoin = JSON.parse(readFileSync(configPath, 'utf8')) as {
          theme: string;
          market: { markets: Array<{ name: string }>; internalMarkets: Array<{ name: string; enterpriseIds: string[] }> };
        };
        if (
          JSON.stringify(syncJoin.added) !== JSON.stringify(['org-acme-corp']) ||
          savedAfterJoin.theme !== 'dark' ||
          JSON.stringify(savedAfterJoin.market.markets.map((m) => m.name)) !== JSON.stringify(['partner']) ||
          JSON.stringify(savedAfterJoin.market.internalMarkets.map((m) => m.name)) !== JSON.stringify(['manual-lab', 'org-acme-corp'])
        ) {
          return {
            ok: false,
            reason: 'internal-markets-sync',
            diff: `join sync mismatch: sync=${JSON.stringify(syncJoin)} saved=${JSON.stringify(savedAfterJoin)}`,
          };
        }

        const fetchedAcme = await ensureInternalMarketIndex('org-acme-corp', acme.id, {
          configPath,
          marketDir,
          fetcher: authedFetcher('sess-alice'),
        });
        if (
          fetchedAcme.signature !== 'ok' ||
          fetchedAcme.index.name !== 'org-acme-corp' ||
          fetchedAcme.index.sequence !== 3 ||
          JSON.stringify(fetchedAcme.index.plugins.map((p) => p.name)) !== JSON.stringify(['acme-briefing-helper'])
        ) {
          return {
            ok: false,
            reason: 'internal-market-fetch',
            diff: `ensureInternalMarketIndex acme mismatch: ${JSON.stringify(fetchedAcme)}`,
          };
        }

        // Alice leaves Acme Corp and joins Beta Labs -> 403 on Acme, auto-sync switches internalMarkets to Beta Labs.
        store.removeMembership(acme.id, 'member-alice');
        const departedRes = await route(
          new Request('https://members.elanous.test/v1/orgs/acme-corp/market/index.json', {
            headers: { authorization: 'Bearer sess-alice' },
          }),
        );
        if (departedRes.status !== 403) {
          return {
            ok: false,
            reason: 'departed-403',
            diff: `departed member expected 403, got ${departedRes.status}`,
          };
        }

        store.addMembership(beta.id, 'member-alice', 'member');
        const syncSwitch = await refreshInternalMarketsFromMemberServer({
          serverOrigin: 'https://members.elanous.test',
          configPath,
          fetcher: authedFetcher('sess-alice'),
        });
        if (
          JSON.stringify(syncSwitch.added) !== JSON.stringify(['org-beta-labs']) ||
          JSON.stringify(syncSwitch.removed) !== JSON.stringify(['org-acme-corp']) ||
          JSON.stringify(syncSwitch.internalMarkets.map((m) => m.name)) !== JSON.stringify(['manual-lab', 'org-beta-labs'])
        ) {
          return {
            ok: false,
            reason: 'internal-markets-switch',
            diff: `switch sync mismatch: ${JSON.stringify(syncSwitch)}`,
          };
        }

        const fetchedBeta = await ensureInternalMarketIndex('org-beta-labs', beta.id, {
          configPath,
          marketDir,
          fetcher: authedFetcher('sess-alice'),
        });
        if (
          fetchedBeta.signature !== 'ok' ||
          JSON.stringify(fetchedBeta.index.plugins.map((p) => p.name)) !== JSON.stringify(['beta-qa-runner'])
        ) {
          return {
            ok: false,
            reason: 'internal-market-fetch',
            diff: `ensureInternalMarketIndex beta mismatch: ${JSON.stringify(fetchedBeta)}`,
          };
        }

        let insecureRejected = false;
        try {
          syncInternalMarketsFromMemberships(
            [
              {
                orgId: beta.id,
                orgSlug: 'beta-labs',
                name: 'org-beta-labs',
                url: 'http://insecure.example.test/v1/orgs/beta-labs/market/',
                enterpriseIds: [beta.id],
                trustedKeys: [betaKey],
              },
            ],
            { configPath },
          );
        } catch (error) {
          insecureRejected = error instanceof Error && error.message.includes('unsafe internal market URL');
        }
        if (!insecureRejected) {
          return { ok: false, reason: 'insecure-url-rejected', diff: 'expected unsafe internal market URL rejection' };
        }

        ctx.recorder.event('ent-market-serve.internal-markets', {
          addedOnJoin: syncJoin.added,
          addedOnSwitch: syncSwitch.added,
          removedOnSwitch: syncSwitch.removed,
          betaPlugin: fetchedBeta.index.plugins.map((p) => p.name),
        });
        ctx.recorder.event(SIMKIT_METRIC_EVENT, {
          tasks: 3,
          completed: 3,
          hints: 0,
          calls: 8,
          timeMs: 120,
        });

        return { ok: true };
      } finally {
        store.close();
      }
    },
  },
];
