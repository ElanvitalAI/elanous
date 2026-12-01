/**
 * ENT-MARKET-SERVE E4 simulation & security contract suite.
 *
 * Proves:
 *  1. Authenticated org member fetches `GET /v1/orgs/<org>/market/index.json` through real Nexus `routeRequest`
 *     and receives a valid Ed25519-signed `MarketplaceIndex` verified by `verifyIndex` (`src/market/signed-index.ts`),
 *     with per-org isolated keys and zero private key leakage.
 *  2. Unauthenticated requests receive 401; authenticated members of a different org, personal non-members,
 *     unknown org slugs, and departed members (`left_at` set) all receive 403 (`forbidden-org-market`).
 *  3. Daemon `refreshInternalMarketsFromMemberServer` / `syncInternalMarketsFromMemberships` automatically
 *     reconciles `config.market.internalMarkets` on join, update, switch, and leave (preserving unrelated config
 *     and manual non-org entries), and feeds directly into real `ensureInternalMarketIndex` (`src/plugins/install/market-fetch.ts`).
 */
import { describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { verifyIndex } from '../../market/signed-index.js';
import { refreshInternalMarketsFromMemberServer, syncInternalMarketsFromMemberships } from '../../plugins/install/internal-markets-sync.js';
import { ensureInternalMarketIndex } from '../../plugins/install/market-fetch.js';
import { createDevProxyRuntimeRef } from '../api/admin-dev-proxy.js';
import { routeRequest, type NexusHttpServerOpts } from '../api/http-server.js';
import { createOrgMarketApi } from './org-market-api.js';
import { createOrgMarketStore } from './org-market-store.js';

const sha256 = (text: string): string => createHash('sha256').update(text).digest('hex');

function createFixture() {
  const dir = mkdtempSync(join(tmpdir(), 'ent-market-serve-'));
  const dbPath = join(dir, 'members.sqlite');
  const configPath = join(dir, 'config.json');
  const marketDir = join(dir, 'markets');
  const store = createOrgMarketStore({ dbPath });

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
    artifact: { sha256: sha256('acme-briefing-helper-1.0.0'), bytes: 2048, key: 'market/acme-briefing-helper-1.0.0.tgz' },
    createdBy: 'member-alice',
  });
  store.publishItem({
    orgId: acme.id,
    kind: 'knowledge-pack',
    name: 'acme-style-guide',
    version: '1.2.0',
    description: 'Internal design standards',
    artifact: { sha256: sha256('acme-style-guide-1.2.0'), bytes: 1024, key: 'market/acme-style-guide-1.2.0.tgz' },
    createdBy: 'member-alice',
  });
  store.publishItem({
    orgId: beta.id,
    kind: 'plugin',
    name: 'beta-qa-runner',
    version: '0.5.0',
    description: 'Internal QA plugin for Beta Labs',
    capabilities: ['test'],
    artifact: { sha256: sha256('beta-qa-runner-0.5.0'), bytes: 4096, key: 'market/beta-qa-runner-0.5.0.tgz' },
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

  return { dir, dbPath, configPath, marketDir, store, acme, beta, orgMarketApi, route };
}

describe('ENT-MARKET-SERVE: per-org signed market index API, 403 isolation, and internalMarkets auto-sync', () => {
  test('authenticated org member gets Ed25519-signed /v1/orgs/<org>/market/index.json verified by verifyIndex', async () => {
    const f = createFixture();
    try {
      const res = await f.route(
        new Request('https://members.elanous.test/v1/orgs/acme-corp/market/index.json', {
          headers: { authorization: 'Bearer sess-alice' },
        }),
      );
      expect(res.status).toBe(200);
      expect(res.headers.get('cache-control')).toBe('no-store');
      expect(res.headers.get('x-elanous-key-id')).toMatch(/^[a-f0-9]{8}$/);

      const rawText = await res.text();
      expect(rawText).not.toContain('PRIVATE KEY');

      const body = JSON.parse(rawText) as {
        orgId: string;
        orgSlug: string;
        marketName: string;
        sequence: number;
        keyId: string;
        publicKey: string;
        marketplaceJson: string;
        signature: string;
        trustedKeys: Array<{ keyId: string; publicKey: string }>;
      };

      expect(body.orgId).toBe(f.acme.id);
      expect(body.orgSlug).toBe('acme-corp');
      expect(body.marketName).toBe('org-acme-corp');
      expect(body.sequence).toBe(3);

      // Verify Ed25519 signature via real `verifyIndex`.
      const bytes = new TextEncoder().encode(body.marketplaceJson);
      const verified = verifyIndex({
        marketplaceBytes: bytes,
        signatureText: body.signature,
        trustedKeys: body.trustedKeys,
      });
      expect(verified.ok).toBe(true);
      if (!verified.ok) throw new Error(verified.detail);
      expect(verified.keyId).toBe(body.keyId);
      expect(verified.index.plugins.map(p => p.name)).toEqual(['acme-briefing-helper']);
      expect(verified.index.knowledgePacks).toEqual([
        expect.objectContaining({ name: 'acme-style-guide', visibility: 'internal', enterpriseId: f.acme.id }),
      ]);

      // Cross-org key cannot verify Acme's index; tampered bytes fail signature verification.
      const betaKey = f.store.ensureOrgKey(f.beta.id);
      const wrongKey = verifyIndex({
        marketplaceBytes: bytes,
        signatureText: body.signature,
        trustedKeys: [betaKey],
      });
      expect(wrongKey).toMatchObject({ ok: false, reason: 'unknown-key' });

      const tampered = verifyIndex({
        marketplaceBytes: new TextEncoder().encode(body.marketplaceJson.replace('acme-briefing-helper', 'tampered-plugin')),
        signatureText: body.signature,
        trustedKeys: body.trustedKeys,
      });
      expect(tampered).toMatchObject({ ok: false, reason: 'bad-signature' });
    } finally {
      f.store.close();
      rmSync(f.dir, { recursive: true, force: true });
    }
  });

  test('unauthenticated requests get 401; other-org, non-member, unknown-org, and departed member sessions get 403', async () => {
    const f = createFixture();
    try {
      // Unauthenticated -> 401 on all org market endpoints.
      for (const path of [
        '/v1/orgs/acme-corp/market/index.json',
        '/v1/orgs/acme-corp/market/marketplace.json',
        '/v1/orgs/acme-corp/market/index.sig',
        '/v1/members/me/markets',
      ]) {
        const res = await f.route(new Request(`https://members.elanous.test${path}`));
        expect(res.status).toBe(401);
      }

      // Bob (Beta Labs member) requesting Acme Corp market -> 403 across all resources.
      for (const resource of ['index.json', 'marketplace.json', 'index.sig']) {
        const crossOrg = await f.route(
          new Request(`https://members.elanous.test/v1/orgs/acme-corp/market/${resource}`, {
            headers: { authorization: 'Bearer sess-bob' },
          }),
        );
        expect(crossOrg.status).toBe(403);
        expect(await crossOrg.json()).toEqual({ error: 'forbidden-org-market' });
      }

      // Carol (personal account with no org) -> 403.
      const nonMember = await f.route(
        new Request('https://members.elanous.test/v1/orgs/acme-corp/market/index.json', {
          headers: { authorization: 'Bearer sess-carol' },
        }),
      );
      expect(nonMember.status).toBe(403);

      // Unknown org slug -> 403 (never leaks existence).
      const unknownOrg = await f.route(
        new Request('https://members.elanous.test/v1/orgs/nonexistent-corp/market/index.json', {
          headers: { authorization: 'Bearer sess-alice' },
        }),
      );
      expect(unknownOrg.status).toBe(403);

      // Alice leaves Acme Corp -> immediate 403 even with still-valid session token.
      f.store.removeMembership(f.acme.id, 'member-alice');
      const afterLeave = await f.route(
        new Request('https://members.elanous.test/v1/orgs/acme-corp/market/index.json', {
          headers: { authorization: 'Bearer sess-alice' },
        }),
      );
      expect(afterLeave.status).toBe(403);

      // POST to org market index -> 405.
      const wrongMethod = await f.route(
        new Request('https://members.elanous.test/v1/orgs/beta-labs/market/index.json', {
          method: 'POST',
          headers: { authorization: 'Bearer sess-bob' },
        }),
      );
      expect(wrongMethod.status).toBe(405);
    } finally {
      f.store.close();
      rmSync(f.dir, { recursive: true, force: true });
    }
  });

  test('daemon auto-syncs internalMarkets on org join/switch/leave and real ensureInternalMarketIndex verifies end-to-end', async () => {
    const f = createFixture();
    try {
      // Seed user config with unrelated settings and one manual non-org internal market.
      const manualKey = f.store.ensureOrgKey(f.beta.id);
      writeFileSync(
        f.configPath,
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
                  trustedKeys: [{ keyId: manualKey.keyId, publicKey: manualKey.publicKey }],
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
          return f.route(new Request(url, { method: init?.method ?? 'GET', headers }));
        }) as typeof fetch;

      // 1. Alice syncs while member of Acme Corp -> `org-acme-corp` automatically added, manual & public configs preserved.
      const sync1 = await refreshInternalMarketsFromMemberServer({
        serverOrigin: 'https://members.elanous.test',
        configPath: f.configPath,
        fetcher: authedFetcher('sess-alice'),
      });
      expect(sync1.added).toEqual(['org-acme-corp']);
      expect(sync1.updated).toEqual([]);
      expect(sync1.removed).toEqual([]);

      const saved1 = JSON.parse(readFileSync(f.configPath, 'utf8')) as {
        theme: string;
        market: { markets: Array<{ name: string }>; internalMarkets: Array<{ name: string; enterpriseIds: string[] }> };
      };
      expect(saved1.theme).toBe('dark');
      expect(saved1.market.markets.map(m => m.name)).toEqual(['partner']);
      expect(saved1.market.internalMarkets.map(m => m.name)).toEqual(['manual-lab', 'org-acme-corp']);

      // 2. Real `ensureInternalMarketIndex` consumes the auto-synced config and verifies Ed25519 + enterpriseId end-to-end!
      const fetched = await ensureInternalMarketIndex('org-acme-corp', f.acme.id, {
        configPath: f.configPath,
        marketDir: f.marketDir,
        fetcher: authedFetcher('sess-alice'),
      });
      expect(fetched.signature).toBe('ok');
      expect(fetched.index.name).toBe('org-acme-corp');
      expect(fetched.index.sequence).toBe(3);
      expect(fetched.index.plugins.map(p => p.name)).toEqual(['acme-briefing-helper']);

      // 3. New publication bumps sequence (3 -> 4) and refresh verifies cleanly.
      f.store.publishItem({
        orgId: f.acme.id,
        kind: 'plugin',
        name: 'acme-booth-tool',
        version: '1.0.0',
        capabilities: ['project.files:read'],
        artifact: { sha256: sha256('acme-booth-tool-1.0.0'), bytes: 3072, key: 'market/acme-booth-tool-1.0.0.tgz' },
      });
      const refreshed = await ensureInternalMarketIndex('org-acme-corp', f.acme.id, {
        configPath: f.configPath,
        marketDir: f.marketDir,
        fetcher: authedFetcher('sess-alice'),
        refresh: true,
      });
      expect(refreshed.index.sequence).toBe(4);
      expect(refreshed.index.plugins.map(p => p.name)).toEqual(['acme-booth-tool', 'acme-briefing-helper']);

      // 4. Alice leaves Acme Corp and joins Beta Labs -> auto-sync removes `org-acme-corp` and adds `org-beta-labs`.
      f.store.removeMembership(f.acme.id, 'member-alice');
      f.store.addMembership(f.beta.id, 'member-alice', 'member');

      const sync2 = await refreshInternalMarketsFromMemberServer({
        serverOrigin: 'https://members.elanous.test',
        configPath: f.configPath,
        fetcher: authedFetcher('sess-alice'),
      });
      expect(sync2.added).toEqual(['org-beta-labs']);
      expect(sync2.removed).toEqual(['org-acme-corp']);
      expect(sync2.internalMarkets.map(m => m.name)).toEqual(['manual-lab', 'org-beta-labs']);

      // Revoked org market is no longer configured locally; new org market verifies immediately.
      await expect(
        ensureInternalMarketIndex('org-acme-corp', f.acme.id, {
          configPath: f.configPath,
          marketDir: f.marketDir,
          fetcher: authedFetcher('sess-alice'),
        }),
      ).rejects.toThrow('market not configured');

      const betaFetched = await ensureInternalMarketIndex('org-beta-labs', f.beta.id, {
        configPath: f.configPath,
        marketDir: f.marketDir,
        fetcher: authedFetcher('sess-alice'),
      });
      expect(betaFetched.signature).toBe('ok');
      expect(betaFetched.index.plugins.map(p => p.name)).toEqual(['beta-qa-runner']);

      // 5. Unsafe non-HTTPS URL rejected fail-closed by syncInternalMarketsFromMemberships.
      expect(() =>
        syncInternalMarketsFromMemberships(
          [
            {
              orgId: f.beta.id,
              orgSlug: 'beta-labs',
              name: 'org-beta-labs',
              url: 'http://insecure.example.test/v1/orgs/beta-labs/market/',
              enterpriseIds: [f.beta.id],
              trustedKeys: [manualKey],
            },
          ],
          { configPath: f.configPath },
        ),
      ).toThrow('unsafe internal market URL');
    } finally {
      f.store.close();
      rmSync(f.dir, { recursive: true, force: true });
    }
  });
});
