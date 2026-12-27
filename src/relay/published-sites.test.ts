import { afterEach, expect, test } from 'bun:test';
import { generateKeyPairSync } from 'node:crypto';
import { generateDaemonKeyPair, serverIdFromPublicKey } from './channel.js';
import { enrollmentPolicy } from './enrollment-policy.js';
import { createPublishedSites } from './published-sites.js';
import { startRelayServer } from './relay-server.js';

let relay: ReturnType<typeof startRelayServer> | undefined;
afterEach(() => { relay?.stop(); relay = undefined; });

const TOKEN = 'ems_published_sites_test_token_0001';
type Asked = { url: string; method: string; headers: Headers; body: string };
async function start(answer: (asked: Asked) => Response | Promise<Response>, more: Partial<Parameters<typeof startRelayServer>[0]> = {}) {
  const asked: Asked[] = [];
  const serverId = serverIdFromPublicKey((await generateDaemonKeyPair()).publicKey);
  const publicKey = generateKeyPairSync('ed25519').publicKey.export({ format: 'der', type: 'spki' }).subarray(-32).toString('base64url');
  relay = startRelayServer({ port: 0, publicDomain: 'elanous.app', trustedHostKeys: new Map([[serverId, publicKey]]), publicDispatchRoutes: new Map([['alice', { serverId, ownerMemberId: 'mem_alice' }]]), memberRequired: true, hostOwnerMemberIds: new Map([[serverId, 'mem_alice']]), validateMemberToken: async () => null, ...more, publishedSites: createPublishedSites({ memberUrl: 'https://members.test/', token: TOKEN, timeoutMs: enrollmentPolicy.requestTimeoutMs, fetchImpl: async (url, init) => {
    const one = { url, method: String(init.method), headers: new Headers(init.headers), body: init.body ? await new Response(init.body).text() : '' };
    asked.push(one);
    return answer(one);
  } }) });
  const port = relay.port;
  const visit = (host: string, path = '/', init: RequestInit = {}) => fetch(`http://127.0.0.1:${port}${path}`, { ...init, redirect: 'manual', headers: { ...(init.headers as Record<string, string>), host } });
  return { asked, visit };
}

test('a published page is asked of the member server without the visitor’s cookies, and only safe headers come back', async () => {
  const { asked, visit } = await start(() => new Response('hello', { headers: { 'content-type': 'text/html', 'content-security-policy': 'sandbox allow-scripts', 'set-cookie': 'a=1', 'x-inner': '1' } }));
  const answer = await visit('hair--alice.elanous.app', '/menu?x=1', { headers: { cookie: 'other=1', authorization: 'Basic x', 'x-forwarded-for': '6.6.6.6, 203.0.113.7', 'x-elanous-relay-key': 'made up', range: 'bytes=0-3' } });
  expect(await answer.text()).toBe('hello');
  expect([answer.headers.get('content-security-policy'), answer.headers.get('set-cookie'), answer.headers.get('x-inner')]).toEqual(['sandbox allow-scripts', null, null]);
  expect(asked.map(one => one.url)).toEqual(['https://members.test/v1/sites/alice/hair/menu?x=1']);
  const sent = asked[0]!.headers;
  expect([sent.get('cookie'), sent.get('authorization'), sent.get('x-elanous-relay-key'), sent.get('x-elanous-visitor'), sent.get('range')]).toEqual([null, null, TOKEN, '203.0.113.7', 'bytes=0-3']);
});

test('what a visitor sends goes through, other methods do not', async () => {
  const { asked, visit } = await start(() => Response.json({ answer: 'ok' }));
  expect(await (await visit('hair--alice.elanous.app', '/__elanous/send', { method: 'POST', body: '{"id":1}' })).json()).toEqual({ answer: 'ok' });
  expect(asked[0]!.body).toBe('{"id":1}');
  expect((await visit('hair--alice.elanous.app', '/', { method: 'DELETE' })).status).toBe(405);
  expect(asked.length).toBe(1);
});

test('an app opened by hand on a member’s computer, and a bare handle, do not go to the member server', async () => {
  const { asked, visit } = await start(() => new Response('page'), { publicReadableApps: new Set(['alice/notes']) });
  await visit('notes--alice.elanous.app'); await visit('alice.elanous.app');
  expect(asked.length).toBe(0);
  expect(await (await visit('hair--alice.elanous.app')).text()).toBe('page');
});

test('when the member server is silent the visitor gets a plain page', async () => {
  const { visit } = await start(() => { throw new Error('down'); });
  const answer = await visit('hair--alice.elanous.app');
  expect([answer.status, (await answer.text()).includes('잠시 뒤 다시')]).toEqual([503, true]);
});
