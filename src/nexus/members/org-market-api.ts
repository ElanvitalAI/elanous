/**
 * ENT-MARKET-SERVE — Member server HTTP API for per-org signed marketplace indices.
 *
 * Routes:
 *   GET /v1/orgs/<org>/market/index.json       -> JSON envelope { orgId, orgSlug, marketName, sequence, keyId, publicKey, index, marketplaceJson, signature, trustedKeys }
 *   GET /v1/orgs/<org>/market/marketplace.json -> raw signed MarketplaceIndex UTF-8 bytes
 *   GET /v1/orgs/<org>/market/index.sig        -> single-line Ed25519 signature envelope (`signIndex`)
 *   GET /v1/members/me/markets                 -> active org internalMarkets descriptors for daemon auto-sync
 *
 * Security invariants:
 *   - Unauthenticated request -> 401 (`unauthorized`).
 *   - Authenticated member outside target org (or departed `left_at IS NOT NULL`) -> 403 (`forbidden-org-market`).
 *   - Non-GET methods -> 405 (`method-not-allowed`).
 *   - Private signing keys never leave `OrgMarketStore`.
 */
import type { OrgMarketStore } from './org-market-store.js';

export interface AuthenticatedOrgMember {
  readonly memberId: string;
}

export interface OrgInternalMarketDescriptor {
  readonly orgId: string;
  readonly orgSlug: string;
  readonly name: string;
  readonly url: string;
  readonly enterpriseIds: readonly string[];
  readonly trustedKeys: ReadonlyArray<{ readonly keyId: string; readonly publicKey: string }>;
}

export interface OrgMarketApiOptions {
  readonly store: OrgMarketStore;
  /** Resolve the authenticated member from session cookie or bearer token; null = unauthenticated (401). */
  readonly authenticateMember: (request: Request) => AuthenticatedOrgMember | null | Promise<AuthenticatedOrgMember | null>;
  /** Public HTTPS base origin advertised in `/v1/members/me/markets` (e.g. `https://members.elanous.app`). */
  readonly publicOrigin?: string;
}

export interface OrgMarketApi {
  handle(request: Request): Promise<Response | undefined>;
}

const ORG_MARKET_PATH_RE = /^\/v1\/orgs\/([a-zA-Z0-9_-]{1,64})\/market\/(index\.json|marketplace\.json|index\.sig)$/;
const ME_MARKETS_PATH = '/v1/members/me/markets';

export function isOrgMarketPath(path: string): boolean {
  return path === ME_MARKETS_PATH || ORG_MARKET_PATH_RE.test(path);
}

function json(body: unknown, status: number, extraHeaders: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      ...extraHeaders,
    },
  });
}

function marketBaseUrl(origin: string, orgSlug: string): string {
  const cleanOrigin = origin.replace(/\/+$/, '');
  return `${cleanOrigin}/v1/orgs/${orgSlug}/market/`;
}

export function createOrgMarketApi(options: OrgMarketApiOptions): OrgMarketApi {
  return {
    async handle(request: Request): Promise<Response | undefined> {
      const url = new URL(request.url);
      const pathname = url.pathname;

      if (pathname === ME_MARKETS_PATH) {
        if (request.method !== 'GET') return json({ error: 'method-not-allowed' }, 405);
        const member = await options.authenticateMember(request);
        if (!member) return json({ error: 'unauthorized' }, 401);

        const origin = options.publicOrigin ?? url.origin;
        const orgs = options.store.activeOrgsForMember(member.memberId);
        const internalMarkets: OrgInternalMarketDescriptor[] = orgs.map(org => {
          const key = options.store.ensureOrgKey(org.id);
          const name = `org-${org.slug}`.slice(0, 40).replace(/-+$/, '');
          return {
            orgId: org.id,
            orgSlug: org.slug,
            name,
            url: marketBaseUrl(origin, org.slug),
            enterpriseIds: [org.id],
            trustedKeys: [{ keyId: key.keyId, publicKey: key.publicKey }],
          };
        });
        return json({ memberId: member.memberId, internalMarkets }, 200);
      }

      const match = ORG_MARKET_PATH_RE.exec(pathname);
      if (!match) return undefined;

      if (request.method !== 'GET') return json({ error: 'method-not-allowed' }, 405);

      const member = await options.authenticateMember(request);
      if (!member) return json({ error: 'unauthorized' }, 401);

      const orgParam = match[1]!;
      const resource = match[2]!;
      const org = options.store.findOrg(orgParam);
      if (!org || !options.store.isActiveMember(org.id, member.memberId)) {
        return json({ error: 'forbidden-org-market' }, 403);
      }

      const signed = options.store.buildSignedIndex(org.id);

      if (resource === 'marketplace.json') {
        return new Response(signed.marketplaceJson, {
          status: 200,
          headers: {
            'content-type': 'application/json; charset=utf-8',
            'cache-control': 'no-store',
            'x-elanous-key-id': signed.keyId,
            'x-elanous-index-signature': signed.signatureText,
          },
        });
      }

      if (resource === 'index.sig') {
        return new Response(signed.signatureText, {
          status: 200,
          headers: {
            'content-type': 'application/json; charset=utf-8',
            'cache-control': 'no-store',
            'x-elanous-key-id': signed.keyId,
          },
        });
      }

      return json(
        {
          orgId: signed.orgId,
          orgSlug: signed.orgSlug,
          marketName: signed.marketName,
          sequence: signed.sequence,
          keyId: signed.keyId,
          publicKey: signed.publicKey,
          index: signed.index,
          marketplaceJson: signed.marketplaceJson,
          signature: signed.signatureText,
          trustedKeys: [{ keyId: signed.keyId, publicKey: signed.publicKey }],
        },
        200,
        {
          'x-elanous-key-id': signed.keyId,
          'x-elanous-index-signature': signed.signatureText,
        },
      );
    },
  };
}
