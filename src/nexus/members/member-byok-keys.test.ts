// MEMBER-BYOK-KEYS (내부 문서 `ENTERPRISE-SPACE` D8 · §3j · §7):
// Verifies encrypted-at-rest AES-256-GCM storage with AAD member binding, 1-call provider verification on registration,
// masked last-4 listing, member-scoped AI server proxy (booth image edit), strict cross-member isolation,
// revocation, SSRF path rejection, zero-key redaction in responses/audit/DB, and static app-bundle scanning.
import { Database } from 'bun:sqlite';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, test } from 'bun:test';
import { createMemberByokStore } from './member-byok-store.js';
import { isSafeProxyPath, scanBundleForByokKeys } from './member-byok-proxy.js';
import { createMemberByokRoute } from './member-byok-route.js';
import { createMemberStore } from './member-store.js';
import { createMembersApi } from './members-api.js';

const COOKIE_NAME = '__Host-elanous_member_session';
// Source: 내부 문서 `ENTERPRISE-SPACE` §7 — deterministic synthetic clock for test isolation.
const TEST_NOW_MS = 1_800_000_000_000;

async function signupMember(
  store: ReturnType<typeof createMemberStore>,
  sub: string,
  email: string,
): Promise<{ readonly id: string; readonly cookie: string }> {
  const api = createMembersApi({
    store,
    google: {
      redirectUri: 'https://api.example.test/v1/members/oauth/google/callback',
      complete: async () => ({
        identity: { sub, email, emailVerified: true, name: sub },
        intent: { consents: { privacy: 'v1', terms: 'v1' } },
      }),
    } as never,
    successRedirectUri: 'https://app.example.test/member',
    webOrigin: 'https://app.example.test',
    now: () => TEST_NOW_MS,
  });
  const callback = await api.handle(
    new Request('https://api.example.test/v1/members/oauth/google/callback?code=fake&state=valid-state', {
      headers: { cookie: '__Host-elanous_member_oauth_state=fake-state' },
    }),
  );
  expect(callback?.status).toBe(303);
  const token = /__Host-elanous_member_session=([^;]+)/.exec(callback?.headers.get('set-cookie') ?? '')?.[1];
  expect(token).toBeTruthy();
  const member = store.memberForGoogleSub(sub);
  expect(member).not.toBeNull();
  return { id: member!.id, cookie: `${COOKIE_NAME}=${token}` };
}

describe('MEMBER-BYOK-KEYS: encrypted storage, provider verification, member-scoped proxy, zero-key guarantees', () => {
  test('encrypts keys at rest with AES-256-GCM AAD bound to memberId+provider (zero plaintext on disk, cross-member tamper fails closed)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'member-byok-crypto-'));
    const dbPath = join(dir, 'byok.sqlite');
    const masterKey = randomBytes(32); // Source: 내부 문서 `ENTERPRISE-SPACE` D8 AES-256 key size
    const store = createMemberByokStore({ dbPath, masterKey, now: () => new Date(TEST_NOW_MS) });
    const rawSecret = 'hf_synthetic_alpha_secret_9876';
    const rawKeyId = 'hf_kid_alpha_1122';
    try {
      const summary = store.upsertKey(
        'mem_alpha',
        'higgsfield',
        { keyId: rawKeyId, apiKey: rawSecret },
        { label: 'My Higgsfield', verifiedAt: new Date(TEST_NOW_MS).toISOString() },
      );
      expect(summary.provider).toBe('higgsfield');
      expect(summary.last4).toBe('9876');
      expect(JSON.stringify(summary)).not.toContain(rawSecret);
      expect(JSON.stringify(summary)).not.toContain(rawKeyId);

      // Plaintext secret must NEVER appear anywhere in the SQLite file on disk.
      const diskBytes = readFileSync(dbPath).toString('latin1');
      expect(diskBytes).not.toContain(rawSecret);
      expect(diskBytes).not.toContain(rawKeyId);

      // Owner can decrypt for server-internal proxy use; another member gets null.
      expect(store.resolveForProxy('mem_alpha', 'higgsfield')?.secret).toEqual({ keyId: rawKeyId, apiKey: rawSecret });
      expect(store.resolveForProxy('mem_beta', 'higgsfield')).toBeNull();

      // Even if a rogue DB write copies Member A's ciphertext row to Member B, AES-GCM AAD fails closed!
      const rawDb = new Database(dbPath);
      try {
        rawDb.query(`
          INSERT INTO member_byok_keys(
            member_id, provider, last4, label, iv_b64, tag_b64, ciphertext_b64,
            verified_at, created_at, updated_at, revoked_at
          )
          SELECT 'mem_beta', provider, last4, label, iv_b64, tag_b64, ciphertext_b64,
                 verified_at, created_at, updated_at, revoked_at
          FROM member_byok_keys WHERE member_id = 'mem_alpha' AND provider = 'higgsfield'
        `).run();
      } finally {
        rawDb.close();
      }
      expect(() => store.resolveForProxy('mem_beta', 'higgsfield')).toThrow();
    } finally {
      store.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('full HTTP flow through createMembersApi: verify on register, booth proxy with own key only, cross-member denied, zero key in responses/logs', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'member-byok-http-'));
    const dbPath = join(dir, 'byok.sqlite');
    const memberStore = createMemberStore({ path: ':memory:', now: () => TEST_NOW_MS });

    const secretA = 'hf_live_memberA_secret_4321';
    const keyIdA = 'kid_memberA_1001';
    const secretB = 'hf_live_memberB_secret_8765';
    const keyIdB = 'kid_memberB_2002';
    const badSecret = 'hf_invalid_secret_0000';

    const upstreamCalls: Array<{ url: string; method: string; auth: string | null; body: string }> = [];
    const fakeFetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      const headers = new Headers(init?.headers);
      const auth = headers.get('authorization');
      const body = typeof init?.body === 'string' ? init.body : '';
      upstreamCalls.push({ url, method, auth, body });

      if (url === 'https://api.higgsfield.ai/v1/account' && method === 'GET') {
        if (auth === `Key ${keyIdA}:${secretA}` || auth === `Key ${keyIdB}:${secretB}`) {
          return new Response(JSON.stringify({ ok: true, plan: 'byok' }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        }
        // Simulate upstream echoing bad credential in error body — proxy/route must never leak it.
        return new Response(JSON.stringify({ error: `rejected ${auth}` }), {
          status: 401,
          headers: { 'content-type': 'application/json' },
        });
      }

      if (url === 'https://api.higgsfield.ai/v1/image-edit' && method === 'POST') {
        const ownerTag = auth === `Key ${keyIdA}:${secretA}` ? 'memberA' : auth === `Key ${keyIdB}:${secretB}` ? 'memberB' : 'unknown';
        // Intentionally echo auth in a debug field to prove proxy redaction strips it before returning!
        return new Response(JSON.stringify({
          imageUrl: `https://cdn.example.test/${ownerTag}/booth-edited.png`,
          usedBy: ownerTag,
          echoDebug: `debug:${auth}`,
        }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }

      return new Response(JSON.stringify({ error: 'not-found' }), {
        status: 404,
        headers: { 'content-type': 'application/json' },
      });
    };

    const byokRoute = createMemberByokRoute({
      memberStore,
      dbPath,
      masterKey: randomBytes(32), // Source: 내부 문서 `ENTERPRISE-SPACE` D8 AES-256 key size
      now: () => new Date(TEST_NOW_MS),
      proxy: { fetch: fakeFetch, newRequestId: () => 'req-byok-1' },
    });

    const api = createMembersApi({
      store: memberStore,
      byokRoute,
      google: { redirectUri: 'https://api.example.test/v1/members/oauth/google/callback' } as never,
      successRedirectUri: 'https://app.example.test/member',
      webOrigin: 'https://app.example.test',
      now: () => TEST_NOW_MS,
    });

    try {
      const memberA = await signupMember(memberStore, 'sub-member-a', 'a@example.test');
      const memberB = await signupMember(memberStore, 'sub-member-b', 'b@example.test');

      // 0. Unauthenticated requests are rejected 401
      expect((await api.handle(new Request('https://api.example.test/v1/members/byok-keys')))?.status).toBe(401);
      expect((await api.handle(new Request('https://api.example.test/v1/members/ai-proxy/higgsfield', {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: 'https://app.example.test' },
        body: JSON.stringify({ path: '/v1/image-edit', body: {} }),
      })))?.status).toBe(401);

      // 1. Invalid key fails verification (422), is NOT stored, and secret never leaks in response
      const rejected = await api.handle(new Request('https://api.example.test/v1/members/byok-keys', {
        method: 'POST',
        headers: {
          cookie: memberA.cookie,
          origin: 'https://app.example.test',
          'content-type': 'application/json',
        },
        body: JSON.stringify({ provider: 'higgsfield', keyId: 'kid_bad', apiKey: badSecret }),
      }));
      expect(rejected?.status).toBe(422);
      const rejectedText = await rejected!.text();
      expect(rejectedText).not.toContain(badSecret);
      expect(upstreamCalls).toHaveLength(1);

      // 2. Member A registers valid Higgsfield key → 1 upstream verify call, returns last4 only
      const registeredA = await api.handle(new Request('https://api.example.test/v1/members/byok-keys', {
        method: 'POST',
        headers: {
          cookie: memberA.cookie,
          origin: 'https://app.example.test',
          'content-type': 'application/json',
        },
        body: JSON.stringify({ provider: 'higgsfield', keyId: keyIdA, apiKey: secretA, label: 'Booth Track Key' }),
      }));
      expect(registeredA?.status).toBe(201);
      const regAText = await registeredA!.text();
      expect(regAText).not.toContain(secretA);
      expect(regAText).not.toContain(keyIdA);
      const regAJson = JSON.parse(regAText) as { verified: boolean; key: { provider: string; last4: string; label: string } };
      expect(regAJson).toMatchObject({
        verified: true,
        key: { provider: 'higgsfield', last4: '4321', label: 'Booth Track Key' },
      });

      // GET /v1/members/byok-keys returns last4 only for Member A, empty for Member B
      const listA = await api.handle(new Request('https://api.example.test/v1/members/byok-keys', {
        headers: { cookie: memberA.cookie },
      }));
      expect(listA?.status).toBe(200);
      const listAText = await listA!.text();
      expect(listAText).toContain('4321');
      expect(listAText).not.toContain(secretA);
      expect(listAText).not.toContain(keyIdA);

      const listB = await api.handle(new Request('https://api.example.test/v1/members/byok-keys', {
        headers: { cookie: memberB.cookie },
      }));
      expect(await listB!.json()).toEqual({ keys: [] });

      // 3. Member A invokes booth image-edit through server proxy → uses Member A's key, redacts echoed secret
      const proxyA = await api.handle(new Request('https://api.example.test/v1/members/ai-proxy/higgsfield', {
        method: 'POST',
        headers: {
          cookie: memberA.cookie,
          origin: 'https://app.example.test',
          'content-type': 'application/json',
        },
        body: JSON.stringify({ path: '/v1/image-edit', body: { prompt: 'navy wall, clear logo area' } }),
      }));
      expect(proxyA?.status).toBe(200);
      const proxyAText = await proxyA!.text();
      expect(proxyAText).not.toContain(secretA);
      expect(proxyAText).not.toContain(keyIdA);
      expect(proxyAText).toContain('[REDACTED]');
      const proxyAJson = JSON.parse(proxyAText) as { ok: boolean; keyLast4: string; data: { usedBy: string; imageUrl: string } };
      expect(proxyAJson.ok).toBe(true);
      expect(proxyAJson.keyLast4).toBe('4321');
      expect(proxyAJson.data.usedBy).toBe('memberA');
      expect(upstreamCalls[upstreamCalls.length - 1]?.auth).toBe(`Key ${keyIdA}:${secretA}`);

      // 4. Cross-member isolation: Member B CANNOT use Member A's key even when spoofing memberId in body
      const callsBeforeB = upstreamCalls.length;
      const proxyBNoKey = await api.handle(new Request('https://api.example.test/v1/members/ai-proxy/higgsfield', {
        method: 'POST',
        headers: {
          cookie: memberB.cookie,
          origin: 'https://app.example.test',
          'content-type': 'application/json',
        },
        body: JSON.stringify({ memberId: memberA.id, path: '/v1/image-edit', body: { prompt: 'steal key' } }),
      }));
      expect(proxyBNoKey?.status).toBe(403);
      const proxyBNoKeyJson = await proxyBNoKey!.json() as { error: string; guidance: string };
      expect(proxyBNoKeyJson.error).toBe('byok-key-not-registered');
      expect(proxyBNoKeyJson.guidance).toContain('profile');
      expect(upstreamCalls).toHaveLength(callsBeforeB);

      // 5. Member B registers own key → proxy uses ONLY Member B's key
      const regB = await api.handle(new Request('https://api.example.test/v1/members/byok-keys', {
        method: 'POST',
        headers: {
          cookie: memberB.cookie,
          origin: 'https://app.example.test',
          'content-type': 'application/json',
        },
        body: JSON.stringify({ provider: 'higgsfield', keyId: keyIdB, apiKey: secretB }),
      }));
      expect(regB?.status).toBe(201);

      const proxyB = await api.handle(new Request('https://api.example.test/v1/members/ai-proxy/higgsfield', {
        method: 'POST',
        headers: {
          cookie: memberB.cookie,
          origin: 'https://app.example.test',
          'content-type': 'application/json',
        },
        body: JSON.stringify({ path: '/v1/image-edit', body: { prompt: 'warm lighting' } }),
      }));
      expect(proxyB?.status).toBe(200);
      const proxyBText = await proxyB!.text();
      expect(proxyBText).not.toContain(secretA);
      expect(proxyBText).not.toContain(secretB);
      expect((JSON.parse(proxyBText) as { data: { usedBy: string } }).data.usedBy).toBe('memberB');

      // 6. SSRF path guard refuses unsafe paths fail-closed (0 upstream calls)
      const callsBeforeSsrf = upstreamCalls.length;
      for (const badPath of ['https://evil.invalid/v1/x', '/v1/../../etc/passwd', '/v1/@evil/edit', '/admin/secret']) {
        expect(isSafeProxyPath(badPath)).toBe(false);
        const denied = await api.handle(new Request('https://api.example.test/v1/members/ai-proxy/higgsfield', {
          method: 'POST',
          headers: {
            cookie: memberA.cookie,
            origin: 'https://app.example.test',
            'content-type': 'application/json',
          },
          body: JSON.stringify({ path: badPath, body: {} }),
        }));
        expect(denied?.status).toBe(400);
      }
      expect(upstreamCalls).toHaveLength(callsBeforeSsrf);

      // 7. Revoking Member A's key blocks subsequent proxy calls for Member A while leaving Member B intact
      const delA = await api.handle(new Request('https://api.example.test/v1/members/byok-keys/higgsfield', {
        method: 'DELETE',
        headers: { cookie: memberA.cookie, origin: 'https://app.example.test' },
      }));
      expect(delA?.status).toBe(200);
      const afterRevokeA = await api.handle(new Request('https://api.example.test/v1/members/ai-proxy/higgsfield', {
        method: 'POST',
        headers: {
          cookie: memberA.cookie,
          origin: 'https://app.example.test',
          'content-type': 'application/json',
        },
        body: JSON.stringify({ path: '/v1/image-edit', body: {} }),
      }));
      expect(afterRevokeA?.status).toBe(403);

      // Zero secret bytes anywhere in SQLite audit table or DB file on disk
      const dbRaw = readFileSync(dbPath).toString('latin1');
      for (const secret of [secretA, keyIdA, secretB, keyIdB, badSecret]) {
        expect(dbRaw).not.toContain(secret);
      }
    } finally {
      byokRoute.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('static app-bundle scanner enforces zero embedded provider keys in app bundles', () => {
    const cleanBundle = {
      'index.js': 'export async function editBooth(payload) { return fetch("/v1/members/ai-proxy/higgsfield", { method: "POST", body: JSON.stringify(payload) }); }',
    };
    expect(scanBundleForByokKeys(cleanBundle, ['hf_live_memberA_secret_4321'])).toEqual([]);

    const leakedBundle = {
      'booth.js': 'const hdr = "Authorization: Key kid_123456:sec_987654321"; const k = "hf_live_memberA_secret_4321";',
    };
    const findings = scanBundleForByokKeys(leakedBundle, ['hf_live_memberA_secret_4321']);
    expect(findings.map((f) => f.finding)).toContain('higgsfield-key-header');
    expect(findings.map((f) => f.finding)).toContain('known-member-secret-leak');
  });
});
