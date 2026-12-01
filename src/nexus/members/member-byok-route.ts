// MEMBER-BYOK-KEYS (내부 문서 `ENTERPRISE-SPACE` D8 · §3j · §7):
// Authenticated HTTP routes for member BYOK key management (`/v1/members/byok-keys`)
// and member-scoped AI proxy calls (`/v1/members/ai-proxy/:provider`).
import { join } from 'node:path';
import { nexusRootDir } from '../paths.js';
import type { MemberStore } from './member-store.js';
import { createMemberByokStore, isByokProvider, type MemberByokStore } from './member-byok-store.js';
import { readMemberByokPolicy } from './member-byok-policy.js';
import { proxyMemberAiRequest, verifyMemberByokKey, type ByokProxyOptions } from './member-byok-proxy.js';

const MEMBER_COOKIE = '__Host-elanous_member_session';
const KEYS_PREFIX = '/v1/members/byok-keys';
const PROXY_PREFIX = '/v1/members/ai-proxy/';

export interface MemberByokRouteOptions {
  readonly memberStore: Pick<MemberStore, 'memberForSession' | 'activeForAuth'>;
  readonly dbPath?: string;
  readonly masterKey?: Buffer | Uint8Array;
  readonly proxy?: ByokProxyOptions;
  readonly now?: () => Date;
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
    },
  });
}

function sessionFromCookie(request: Request): string | null {
  const cookieHeader = request.headers.get('cookie') ?? '';
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx < 0) continue;
    const name = part.slice(0, idx).trim();
    if (name === MEMBER_COOKIE) {
      const value = part.slice(idx + 1).trim();
      return value || null;
    }
  }
  return null;
}

async function readBoundedJson(request: Request): Promise<unknown> {
  const text = await request.text();
  if (Buffer.byteLength(text, 'utf8') > readMemberByokPolicy().maxJsonBodyBytes) {
    throw new Error('body-too-large');
  }
  return JSON.parse(text);
}

export function createMemberByokRoute(options: MemberByokRouteOptions) {
  let store: MemberByokStore | undefined;
  const now = options.now ?? (() => new Date());

  const getStore = (): MemberByokStore => {
    store ??= createMemberByokStore({
      dbPath: options.dbPath ?? join(nexusRootDir(), 'members', 'byok-keys.sqlite'),
      ...(options.masterKey ? { masterKey: options.masterKey } : {}),
      now,
    });
    return store;
  };

  const authenticate = (request: Request): { readonly id: string } | null => {
    const token = sessionFromCookie(request);
    if (!token) return null;
    const member = options.memberStore.memberForSession(token, now().toISOString());
    if (!member) return null;
    if (!options.memberStore.activeForAuth(member.id)) return null;
    return { id: member.id };
  };

  return {
    matches(path: string): boolean {
      return path === KEYS_PREFIX || path.startsWith(`${KEYS_PREFIX}/`) || path.startsWith(PROXY_PREFIX);
    },

    async handle(request: Request): Promise<Response | undefined> {
      const url = new URL(request.url);
      const path = url.pathname;
      if (!this.matches(path)) return undefined;

      const member = authenticate(request);
      if (!member) return jsonResponse({ error: 'unauthorized' }, 401);

      const byokStore = getStore();

      // GET /v1/members/byok-keys — list member's own active BYOK keys (last4 only, zero secrets)
      if (path === KEYS_PREFIX && request.method === 'GET') {
        return jsonResponse({ keys: byokStore.listKeys(member.id) });
      }

      // POST /v1/members/byok-keys — verify key with 1 upstream call, then encrypt and store
      if (path === KEYS_PREFIX && request.method === 'POST') {
        let body: unknown;
        try {
          body = await readBoundedJson(request);
        } catch {
          return jsonResponse({ error: 'invalid-request' }, 400);
        }
        if (!body || typeof body !== 'object' || Array.isArray(body)) {
          return jsonResponse({ error: 'invalid-request' }, 400);
        }
        const row = body as Record<string, unknown>;
        if (!isByokProvider(row.provider) || typeof row.apiKey !== 'string' || !row.apiKey.trim()) {
          return jsonResponse({ error: 'invalid-provider-or-key' }, 400);
        }
        if (row.keyId !== undefined && (typeof row.keyId !== 'string' || !row.keyId.trim())) {
          return jsonResponse({ error: 'invalid-key-id' }, 400);
        }
        if (row.label !== undefined && typeof row.label !== 'string') {
          return jsonResponse({ error: 'invalid-label' }, 400);
        }

        const secret = {
          apiKey: row.apiKey.trim(),
          ...(typeof row.keyId === 'string' && row.keyId.trim() ? { keyId: row.keyId.trim() } : {}),
        };
        const verification = await verifyMemberByokKey(row.provider, secret, options.proxy);
        if (!verification.ok) {
          return jsonResponse({
            error: verification.reason ?? 'provider-verification-failed',
            provider: row.provider,
            upstreamStatus: verification.status,
          }, 422);
        }

        try {
          const summary = byokStore.upsertKey(member.id, row.provider, secret, {
            ...(typeof row.label === 'string' ? { label: row.label } : {}),
            verifiedAt: now().toISOString(),
          });
          return jsonResponse({ key: summary, verified: true }, 201);
        } catch {
          return jsonResponse({ error: 'invalid-request' }, 400);
        }
      }

      // DELETE /v1/members/byok-keys/:provider — revoke member's own key for provider
      if (path.startsWith(`${KEYS_PREFIX}/`) && request.method === 'DELETE') {
        const provider = path.slice(`${KEYS_PREFIX}/`.length);
        if (!isByokProvider(provider)) return jsonResponse({ error: 'invalid-provider' }, 400);
        return byokStore.revokeKey(member.id, provider)
          ? jsonResponse({ revoked: true, provider })
          : jsonResponse({ error: 'not-found' }, 404);
      }

      // POST /v1/members/ai-proxy/:provider — proxy using ONLY authenticated member's encrypted key
      if (path.startsWith(PROXY_PREFIX) && request.method === 'POST') {
        const provider = path.slice(PROXY_PREFIX.length);
        if (!isByokProvider(provider)) return jsonResponse({ error: 'invalid-provider' }, 400);
        let body: unknown;
        try {
          body = await readBoundedJson(request);
        } catch {
          return jsonResponse({ error: 'invalid-request' }, 400);
        }
        if (!body || typeof body !== 'object' || Array.isArray(body)) {
          return jsonResponse({ error: 'invalid-request' }, 400);
        }
        const row = body as Record<string, unknown>;
        const method = row.method === 'GET' ? 'GET' : 'POST';
        // Security invariant: memberId is ALWAYS `member.id` from the verified session, never from request body/query.
        const result = await proxyMemberAiRequest(
          byokStore,
          {
            memberId: member.id,
            provider,
            path: typeof row.path === 'string' ? row.path : '',
            method,
            body: row.body,
          },
          options.proxy,
        );
        return jsonResponse(result, result.ok ? 200 : result.status);
      }

      return jsonResponse({ error: 'method-not-allowed' }, 405);
    },

    close(): void {
      store?.close();
      store = undefined;
    },
  };
}
