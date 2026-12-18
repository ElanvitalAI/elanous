import { describe, expect, test } from 'bun:test';
import { mkdtempSync, writeFileSync, chmodSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildPublicDispatchRoutes, createPublicHomeDispatch, loadPublicDispatchRoutes } from './public-dispatch';
import { validateRelayPublicOptions } from './relay-cli';

import { startRelayServer } from './relay-server.js';
import { createMemberStore } from '../nexus/members/member-store.js';
import { createMembersApi } from '../nexus/members/members-api.js';
import { isPublicRoute } from '../nexus/api/public-routes.js';

const a = 'a'.repeat(64);
const b = 'b'.repeat(64);
const trusted = new Set([a, b]);
const owners = new Map([[a, 'member-a'], [b, 'member-b']]);

describe('operator-provisioned public dispatch', () => {
  test('keeps two user labels pinned to separate Nexus hosts', () => {
    const routes = buildPublicDispatchRoutes(new Map([
      ['alice', { serverId: a, ownerMemberId: 'member-a' }],
      ['bob', { serverId: b, ownerMemberId: 'member-b' }],
    ]), trusted, owners);
    expect(routes.get('alice')?.serverId).toBe(a);
    expect(routes.get('bob')?.serverId).toBe(b);
    expect(routes.get('charlie')).toBeUndefined();
  });

  test('rejects unknown hosts, wrong owners, invalid labels, and shared hosts', () => {
    const rejected = [
      new Map([['alice', { serverId: 'c'.repeat(64), ownerMemberId: 'member-c' }]]),
      new Map([['alice', { serverId: a, ownerMemberId: 'member-b' }]]),
      new Map([['a--b', { serverId: a, ownerMemberId: 'member-a' }]]),
      new Map([
        ['alice', { serverId: a, ownerMemberId: 'member-a' }],
        ['bob', { serverId: a, ownerMemberId: 'member-a' }],
      ]),
    ];
    for (const routes of rejected) expect(() => buildPublicDispatchRoutes(routes, trusted, owners)).toThrow('invalid public dispatch route');
  });

  test('loads only an owner-private config and rejects duplicate labels', () => {
    const dir = mkdtempSync(join(tmpdir(), 'relay-dispatch-'));
    const path = join(dir, 'routes.json');
    try {
      const route = { user: 'alice', serverId: a, ownerMemberId: 'member-a' };
      writeFileSync(path, JSON.stringify({ routes: [route] }), { mode: 0o600 });
      expect(loadPublicDispatchRoutes(path).get('alice')).toEqual({ serverId: a, ownerMemberId: 'member-a' });
      chmodSync(path, 0o644);
      expect(() => loadPublicDispatchRoutes(path)).toThrow('owner-only');
      chmodSync(path, 0o600);
      writeFileSync(path, JSON.stringify({ routes: [route, route] }));
      expect(() => loadPublicDispatchRoutes(path)).toThrow('invalid public dispatch config');
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  test('CLI requires member auth and excludes legacy pins for multi-user mode', () => {
    expect(() => validateRelayPublicOptions({ publicDomain: 'elanous.app', publicDispatchConfig: 'routes.json', memberRequired: true })).not.toThrow();
    expect(() => validateRelayPublicOptions({ publicDomain: 'elanous.app', publicDispatchConfig: 'routes.json' })).toThrow('member-required');
    expect(() => validateRelayPublicOptions({ publicDomain: 'elanous.app', publicDispatchConfig: 'routes.json',
      memberRequired: true, publicUserId: 'alice' })).toThrow('single-user pins');
  });
});

test('only unpinned public roots reach the member service without a host key', async () => {
  const store = createMemberStore({ path: ':memory:' });
  const member = store.register({ sub: 'fixture', email: 'private@example.test', emailVerified: true, name: 'Private Name' },
    { consents: { privacy: 'v1', terms: 'v1' } });
  store.claimHandle(member.id, 'river7');
  const api = createMembersApi({
    store, google: { redirectUri: 'https://members.test/v1/members/oauth/google/callback' } as never,
    successRedirectUri: 'https://app.test/complete',
  });
  const calls: Request[] = [];
  const relay = startRelayServer({
    trustedHostKeys: new Map([[a, 'k'.repeat(43)]]),
    publicDomain: 'elanous.app', memberRequired: true, validateMemberToken: async () => null,
    hostOwnerMemberIds: new Map([[a, 'member-a']]),
    publicDispatchRoutes: new Map([['alice', { serverId: a, ownerMemberId: 'member-a' }]]),
    publicHomeDispatch: createPublicHomeDispatch('https://members.test', async request => {
      calls.push(request);
      return await api.handle(request) ?? new Response(null, { status: 404 });
    }),
  });
  try {
    const path = '/v1/members/public-home';
    expect(isPublicRoute('GET', path, { setupMode: false })).toBe(true);
    expect(isPublicRoute('POST', path, { setupMode: false })).toBe(false);
    expect((await api.handle(new Request('https://members.test/v1/members/home')))?.status).toBe(401);
    const visit = (host: string, suffix = '/', method = 'GET') =>
      fetch('http://127.0.0.1:' + relay.port + suffix, { method, headers: { host, cookie: 'fake=1', authorization: 'Bearer fixture' } });
    const response = await visit('river7.elanous.app', '/?handle=alice');
    expect(response.status).toBe(200);
    const html = await response.text();
    expect(html).toContain('<h1>@river7</h1>');
    expect(html).not.toMatch(/private|example\.test/i);
    expect(response.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
    expect(response.headers.has('set-cookie')).toBe(false);
    expect(calls[0]?.url).toBe('https://members.test/v1/members/public-home?handle=river7');
    expect(calls[0]?.headers.has('cookie')).toBe(false);
    expect(calls[0]?.headers.has('authorization')).toBe(false);
    expect((await visit('alice.elanous.app')).status).toBe(401);
    for (const host of ['api.elanous.app', 'a.b.elanous.app', 'notes--river7.elanous.app', 'river7.elanous.app.invalid'])
      expect((await visit(host)).status).toBe(404);
    expect((await visit('river7.elanous.app', '/app/chat')).status).toBe(404);
    expect((await visit('river7.elanous.app', '/', 'POST')).status).toBe(404);
    expect(calls.length).toBe(1);
    expect((await visit('unknown.elanous.app')).status).toBe(404);
  } finally { relay.stop(); store.close(); }
});

test('home dispatch refuses redirects, unrelated HTML and a pin added during lookup', async () => {
  const req = new Request('https://river7.elanous.app/', { headers: { host: 'river7.elanous.app' } });
  expect(() => createPublicHomeDispatch('http://members.test')).toThrow('HTTPS');
  for (const upstream of [Response.redirect('https://other.test'), new Response('private', {
    headers: { 'content-type': 'text/html; charset=utf-8', 'set-cookie': 'private=1' },
  })]) {
    const dispatch = createPublicHomeDispatch('https://members.test', async () => upstream);
    expect(await dispatch(req, () => false)).toBeUndefined();
  }
  let pinned = false;
  const dispatch = createPublicHomeDispatch('https://members.test', async () => {
    pinned = true;
    return new Response('home', { headers: { 'content-type': 'text/html; charset=utf-8', 'x-elanous-public-home': 'river7' } });
  });
  expect(await dispatch(req, () => pinned)).toBeUndefined();
});
