import { expect, test } from 'bun:test';
import { WorkerRegistryStore } from '../worker-registry/store.js';
import { createNexusState } from '../state/state.js';
import { TabRegistry } from '../state/tab-registry.js';
import { NexusEventBus } from './event-bus.js';
import { startNexusHttpServer } from './http-server.js';
import { createMemberStore } from '../members/member-store.js';
import { createMembersApi } from '../members/members-api.js';
import { createRemoteElsCapabilities } from './remote-els-capabilities.js';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { resetElanousConfigDir, setElanousConfigDir } from '../../elanous-config-dir.js';
import { resetUserConfig } from '../../user-config.js';

test('owner bearer on untrusted HTTP cannot read or even open a worker_hosts snapshot', async () => {
  let snapshots = 0;
  const state = createNexusState({ nexusVersion: 'test', phase: 'test' });
  const server = startNexusHttpServer({ state, registry: new TabRegistry(state), eventBus: new NexusEventBus(),
    startPort: 48000 + Math.floor(Math.random() * 1000), metaApi: { bearerToken: 'owner-fixture', noAuth: false },
    trustedTlsEdge: { origin: 'https://nexus.test.invalid', secret: 'synthetic-edge-secret-xxxxxxxxxxxxxxxxxxxxxxxx' },
    workerRegistrySnapshot: () => { snapshots++; throw new Error('must not be read'); },
  });
  try {
    const endpoint = `${server.url}/v1/els/remote-hosts`;
    const owner = { authorization: 'Bearer owner-fixture' };
    expect((await fetch(endpoint)).status).toBe(401);
    const refused = await fetch(endpoint, { headers: owner });
    expect(refused.status).toBe(403);
    expect(await refused.json()).toEqual({ error: 'secure-transport-required' });
    expect((await fetch(endpoint, { headers: { ...owner, 'x-forwarded-proto': 'https',
      'x-forwarded-host': 'nexus.test.invalid', 'x-elanous-tls-edge-secret': 'wrong' } })).status).toBe(403);
    expect((await fetch(endpoint, { headers: { ...owner, 'x-forwarded-proto': 'https',
      'x-forwarded-host': 'other.test.invalid',
      'x-elanous-tls-edge-secret': 'synthetic-edge-secret-xxxxxxxxxxxxxxxxxxxxxxxx' } })).status).toBe(403);
    expect(snapshots).toBe(0);
  } finally { server.stop(); }
});

test('real Nexus HTTP returns one authenticated worker_hosts projection without dialing a remote ELS owner', async () => {
  const now = Date.now();
  const store = new WorkerRegistryStore(':memory:', () => new Date(now));
  store.upsertHost({ name: 'minim5', principal: 'machine-A', elsEndpoint: 'http://100.64.0.2:8790', heartbeatTtlMs: 60_000 });
  let snapshots = 0;
  const state = createNexusState({ nexusVersion: 'test', phase: 'test' });
  const server = startNexusHttpServer({ state, registry: new TabRegistry(state), eventBus: new NexusEventBus(),
    startPort: 48000 + Math.floor(Math.random() * 1000), metaApi: { bearerToken: 'owner-fixture', noAuth: false },
    allowInsecureResourceLedgerLoopbackForTests: true,
    workerRegistrySnapshot: () => { snapshots++; return store.snapshot(); },
  });
  try {
    const endpoint = `${server.url}/v1/els/remote-hosts`;
    expect((await fetch(endpoint)).status).toBe(401);
    expect((await fetch(endpoint, { headers: { 'x-identity': 'hq-control', origin: server.url } })).status).toBe(401);
    expect((await fetch(endpoint, { headers: { authorization: 'Bearer wrong' } })).status).toBe(401);
    expect(snapshots).toBe(0);
    const response = await fetch(endpoint, { headers: { authorization: 'Bearer owner-fixture' } });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ hosts: [{ name: 'minim5', state: 'registered',
      elsEndpoint: 'http://100.64.0.2:8790', principal: 'machine-A', generation: 1 }] });
    expect(snapshots).toBe(1);
    expect((await fetch(`${endpoint}?existing=1`, { headers: { authorization: 'Bearer owner-fixture' } })).status).toBe(200);
    expect(snapshots).toBe(2);
    expect((await fetch(endpoint, { method: 'POST', headers: { authorization: 'Bearer owner-fixture' } })).status).toBe(405);
    expect(snapshots).toBe(2);
  } finally { server.stop(); store.close(); }
});

test('worker_hosts projection keeps expired, revoked and rotated hosts fail-closed from one observed generation', async () => {
  let now = Date.now() - 120_000;
  const store = new WorkerRegistryStore(':memory:', () => new Date(now));
  store.upsertHost({ name: 'minim5', principal: 'machine-A', elsEndpoint: 'http://100.64.0.2:8790', heartbeatTtlMs: 60_000 });
  now = Date.now();
  const state = createNexusState({ nexusVersion: 'test', phase: 'test' });
  const server = startNexusHttpServer({ state, registry: new TabRegistry(state), eventBus: new NexusEventBus(),
    startPort: 48000 + Math.floor(Math.random() * 1000), metaApi: { bearerToken: 'owner-fixture', noAuth: false },
    allowInsecureResourceLedgerLoopbackForTests: true,
    workerRegistrySnapshot: () => store.snapshot(),
  });
  const read = async () => {
    const response = await fetch(`${server.url}/v1/els/remote-hosts`, { headers: { authorization: 'Bearer owner-fixture' } });
    expect(response.status).toBe(200);
    return response.json() as Promise<{ hosts: Array<Record<string, unknown>> }>;
  };
  try {
    expect((await read()).hosts).toMatchObject([{ name: 'minim5', state: 'unavailable', readAllowed: false }]);
    expect((await read()).hosts[0]).not.toHaveProperty('elsEndpoint');
    store.upsertHost({ name: 'minim5', principal: 'machine-B', elsEndpoint: 'http://100.64.0.3:8790', heartbeatTtlMs: 60_000 });
    expect((await read()).hosts).toMatchObject([{ name: 'minim5', state: 'registered',
      principal: 'machine-B', generation: 2, elsEndpoint: 'http://100.64.0.3:8790', readAllowed: false }]);
    expect(JSON.stringify(await read())).not.toContain('100.64.0.2');
    store.revokeHost('minim5');
    const revoked = (await read()).hosts[0]!;
    expect(revoked).toMatchObject({ name: 'minim5', state: 'unavailable', generation: 2, readAllowed: false });
    expect(revoked).not.toHaveProperty('elsEndpoint');
    expect(revoked).not.toHaveProperty('principal');
  } finally { server.stop(); store.close(); }
});

test('worker_hosts read failure and noAuth mode never return partial hosts or use hosts.json', async () => {
  const state = createNexusState({ nexusVersion: 'test', phase: 'test' });
  const opts = { state, registry: new TabRegistry(state), eventBus: new NexusEventBus(),
    startPort: 48000 + Math.floor(Math.random() * 1000),
    allowInsecureResourceLedgerLoopbackForTests: true,
    workerRegistrySnapshot: () => { throw new Error('sensitive /home/owner/worker-registry.sqlite'); },
  };
  const server = startNexusHttpServer({ ...opts, metaApi: { bearerToken: 'owner-fixture', noAuth: false } });
  try {
    const response = await fetch(`${server.url}/v1/els/remote-hosts`, { headers: { authorization: 'Bearer owner-fixture' } });
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: 'worker-registry-unavailable' });
  } finally { server.stop(); }
  const noAuth = startNexusHttpServer({ ...opts, startPort: opts.startPort + 1,
    metaApi: { bearerToken: 'owner-fixture', noAuth: true } });
  try {
    expect((await fetch(`${noAuth.url}/v1/els/remote-hosts`, { headers: { authorization: 'Bearer owner-fixture' } })).status).toBe(401);
  } finally { noAuth.stop(); }
});

test('a consenting verified human session issues an origin-bound GET-only remote-hosts capability', async () => {
  const configDir = mkdtempSync(join(tmpdir(), 'els-consent-'));
  const operatorSecret = 'synthetic-operator-proxy-secret-0123456789';
  writeFileSync(join(configDir, 'operator-secret'), operatorSecret, { mode: 0o600 });
  chmodSync(join(configDir, 'operator-secret'), 0o600);
  writeFileSync(join(configDir, 'config.json'), JSON.stringify({ operator: { enabled: true,
    proxySecretFile: join(configDir, 'operator-secret') } }));
  setElanousConfigDir(configDir);
  resetUserConfig();
  const state = createNexusState({ nexusVersion: 'test', phase: 'test' });
  const members = createMemberStore({ path: ':memory:' });
  const member = members.register({ sub: 'synthetic-owner', email: 'owner@example.test', emailVerified: true,
    name: 'Owner' }, { consents: { privacy: 'v1', terms: 'v1' } });
  const session = members.createSession(member.id).token;
  const other = members.register({ sub: 'synthetic-other', email: 'other@example.test', emailVerified: true,
    name: 'Other' }, { consents: { privacy: 'v1', terms: 'v1' } });
  const otherSession = members.createSession(other.id).token;
  const membersApi = createMembersApi({ store: members,
    google: { redirectUri: 'https://api.example.test/v1/members/oauth/google/callback' } as never,
    successRedirectUri: 'https://app.example.test/member', webOrigin: 'https://app.example.test' });
  let snapshots = 0;
  const server = startNexusHttpServer({ state, registry: new TabRegistry(state), eventBus: new NexusEventBus(),
    startPort: 48000 + Math.floor(Math.random() * 1000), metaApi: { bearerToken: 'owner-fixture', noAuth: false },
    allowInsecureResourceLedgerLoopbackForTests: true,
    membersApi,
    workerRegistrySnapshot: () => { snapshots++; return { at: new Date().toISOString(), maxFreshnessMs: 30_000,
      revision: 1, hosts: [], workers: [] } as unknown as ReturnType<WorkerRegistryStore['snapshot']>; },
  });
  try {
    const grantUrl = `${server.url}/v1/els/remote-hosts/capabilities`;
    const headers = { 'x-elanous-operator': operatorSecret,
      cookie: `__Host-elanous_member_session=${session}`, origin: server.url,
      'content-type': 'application/json' };
    const pageUrl = `${server.url}/v1/els/remote-hosts/consent`;
    expect((await fetch(pageUrl, { headers: { cookie: headers.cookie } })).status).toBe(403);
    const page = await fetch(pageUrl, { headers });
    expect(page.status).toBe(200);
    expect(page.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
    const html = await page.text();
    expect(html).toContain('동의하고 읽기 자격 발급');
    expect(html).toContain('<button id="revoke" type="button" disabled>읽기 자격 철회</button>');
    expect(html).not.toContain('owner-fixture');
    const script = html.match(/<script nonce="[^"]+">([\s\S]*?)<\/script>/)?.[1];
    expect(script).toBeDefined();
    const clicks: Record<string, () => Promise<void>> = {};
    let pauseNextDelete = false;
    let failNextDelete = false;
    let pauseNextPost = false;
    let pagePosts = 0;
    let signalPostStarted: () => void = () => {};
    let releasePostResponse: () => void = () => {};
    const postStarted = new Promise<void>((resolve) => { signalPostStarted = resolve; });
    const postHeld = new Promise<void>((resolve) => { releasePostResponse = resolve; });
    let signalDeleteStarted: () => void = () => {};
    let releaseDeleteResponse: () => void = () => {};
    const deleteStarted = new Promise<void>((resolve) => { signalDeleteStarted = resolve; });
    const deleteHeld = new Promise<void>((resolve) => { releaseDeleteResponse = resolve; });
    let signalFailedDeleteStarted: () => void = () => {};
    let releaseFailedDelete: () => void = () => {};
    const failedDeleteStarted = new Promise<void>((resolve) => { signalFailedDeleteStarted = resolve; });
    const failedDeleteHeld = new Promise<void>((resolve) => { releaseFailedDelete = resolve; });
    const nodes = {
      agree: { addEventListener: (_event: string, handler: () => Promise<void>) => { clicks.agree = handler; } },
      revoke: { disabled: true, addEventListener: (_event: string, handler: () => Promise<void>) => { clicks.revoke = handler; } },
      retry: { disabled: true, addEventListener: (_event: string, handler: () => Promise<void>) => { clicks.retry = handler; } },
      status: { textContent: '' }, grant: { textContent: '' },
    };
    runInNewContext(script!, { document: { getElementById: (id: keyof typeof nodes) => nodes[id] },
      fetch: async (path: string, init: RequestInit) => {
        if (init.method === 'POST') pagePosts++;
        if (failNextDelete && init.method === 'DELETE') {
          failNextDelete = false;
          signalFailedDeleteStarted();
          await failedDeleteHeld;
          return new Response('{"error":"temporarily-unavailable"}', { status: 503 });
        }
        const response = await fetch(`${server.url}${path}`, { ...init, headers: {
          ...Object.fromEntries(new Headers(init.headers).entries()), 'x-elanous-operator': operatorSecret,
          cookie: headers.cookie, origin: server.url,
        } });
        if (pauseNextPost && init.method === 'POST') {
          pauseNextPost = false;
          signalPostStarted();
          await postHeld;
        }
        if (pauseNextDelete && init.method === 'DELETE') {
          pauseNextDelete = false;
          signalDeleteStarted();
          await deleteHeld;
        }
        return response;
      },
    });
    expect(clicks.agree).toBeFunction();
    expect(clicks.revoke).toBeFunction();
    pauseNextPost = true;
    const firstIssue = clicks.agree!();
    await postStarted;
    await clicks.agree!();
    releasePostResponse();
    await firstIssue;
    expect(pagePosts).toBe(1);
    const pageToken = nodes.grant.textContent;
    expect(pageToken).toMatch(/^elrh_[A-Za-z0-9_-]+$/);
    expect(nodes.revoke.disabled).toBe(false);
    await clicks.agree!();
    expect(nodes.grant.textContent).toBe(pageToken);
    for (let i = 0; i < 33; i++) await clicks.agree!();
    expect(pagePosts).toBe(1);
    await clicks.revoke!();
    expect(nodes.grant.textContent).toBe('');
    expect(nodes.revoke.disabled).toBe(true);
    expect((await fetch(`${server.url}/v1/els/remote-hosts`, { headers: { authorization: `Bearer ${pageToken}` } })).status).toBe(401);
    expect(snapshots).toBe(0);
    await clicks.agree!();
    const olderToken = nodes.grant.textContent;
    pauseNextDelete = true;
    const olderDelete = clicks.revoke!();
    await deleteStarted;
    await clicks.agree!();
    const newerToken = nodes.grant.textContent;
    expect(newerToken).not.toBe(olderToken);
    releaseDeleteResponse();
    await olderDelete;
    expect(nodes.grant.textContent).toBe(newerToken);
    expect(nodes.revoke.disabled).toBe(false);
    expect((await fetch(`${server.url}/v1/els/remote-hosts`, { headers: { authorization: `Bearer ${newerToken}` } })).status).toBe(200);
    expect(snapshots).toBe(1);
    await clicks.revoke!();
    expect((await fetch(`${server.url}/v1/els/remote-hosts`, { headers: { authorization: `Bearer ${newerToken}` } })).status).toBe(401);
    expect(snapshots).toBe(1);
    await clicks.agree!();
    const failedOlderToken = nodes.grant.textContent;
    failNextDelete = true;
    const failedOlderDelete = clicks.revoke!();
    await failedDeleteStarted;
    await clicks.agree!();
    const newestToken = nodes.grant.textContent;
    expect(newestToken).not.toBe(failedOlderToken);
    releaseFailedDelete();
    await failedOlderDelete;
    expect(nodes.grant.textContent).toBe(newestToken);
    expect(nodes.status.textContent).toBe('이전 자격 철회 실패');
    const failedOlderStatus = (await fetch(`${server.url}/v1/els/remote-hosts`, { headers: {
      authorization: `Bearer ${failedOlderToken}` } })).status;
    expect(failedOlderStatus).toBe(200);
    expect(html).toContain('<button id="retry" type="button" disabled>이전 자격 철회 재시도</button>');
    expect(clicks.retry).toBeFunction();
    expect(nodes.retry.disabled).toBe(false);
    await clicks.retry!();
    expect(nodes.retry.disabled).toBe(true);
    expect((await fetch(`${server.url}/v1/els/remote-hosts`, { headers: {
      authorization: `Bearer ${failedOlderToken}` } })).status).toBe(401);
    expect((await fetch(`${server.url}/v1/els/remote-hosts`, { headers: {
      authorization: `Bearer ${newestToken}` } })).status).toBe(200);
    expect((await fetch(grantUrl, { method: 'POST', headers: { ...headers,
      'x-elanous-operator': '', authorization: 'Bearer owner-fixture' }, body: '{"consent":true}' })).status).toBe(403);
    expect((await fetch(grantUrl, { method: 'POST', headers: { ...headers, cookie: '' }, body: '{"consent":true}' })).status).toBe(403);
    expect((await fetch(grantUrl, { method: 'POST', headers, body: '{"consent":false}' })).status).toBe(403);
    expect((await fetch(grantUrl, { method: 'POST', headers: { ...headers, origin: 'http://other.invalid' }, body: '{"consent":true}' })).status).toBe(403);
    expect(snapshots).toBe(3);
    const granted = await fetch(grantUrl, { method: 'POST', headers, body: '{"consent":true}' });
    expect(granted.status).toBe(201);
    const body = await granted.json() as { token: string; id: string };
    expect(body.token).toMatch(/^elrh_[A-Za-z0-9_-]+$/);
    expect((await fetch(`${server.url}/v1/els/remote-hosts`, { headers: { authorization: `Bearer ${body.token}` } })).status).toBe(200);
    expect(snapshots).toBe(4);
    expect((await fetch(`${grantUrl}/${body.id}`, { method: 'DELETE', headers: {
      'x-elanous-operator': operatorSecret,
      cookie: `__Host-elanous_member_session=${otherSession}`, origin: server.url } })).status).toBe(404);
    expect((await fetch(`${server.url}/v1/els/remote-hosts`, { headers: { authorization: `Bearer ${body.token}` } })).status).toBe(200);
    expect(snapshots).toBe(5);
    expect((await fetch(`${grantUrl}/${body.id}`, { method: 'DELETE', headers: {
      'x-elanous-operator': operatorSecret, cookie: headers.cookie, origin: server.url } })).status).toBe(200);
    expect((await fetch(`${server.url}/v1/els/remote-hosts`, { headers: { authorization: `Bearer ${body.token}` } })).status).toBe(401);
    expect(snapshots).toBe(5);
    const again = await fetch(grantUrl, { method: 'POST', headers, body: '{"consent":true}' });
    expect(again.status).toBe(201);
    const second = await again.json() as { token: string };
    expect(members.requestDeletion(session)).toBe(true);
    expect((await fetch(`${server.url}/v1/els/remote-hosts`, { headers: { authorization: `Bearer ${second.token}` } })).status).toBe(401);
    expect(snapshots).toBe(5);
    expect((await fetch(grantUrl, { method: 'POST', headers: { authorization: `Bearer ${body.token}` }, body: '{}' })).status).toBe(403);
  } finally { server.stop(); members.close(); resetUserConfig(); resetElanousConfigDir();
    rmSync(configDir, { recursive: true, force: true }); }
});

test('remote-hosts grant is exact-origin, GET-only, expiring and lost on listener restart', () => {
  let now = Date.now();
  const grants = createRemoteElsCapabilities(() => now);
  const binding = { memberId: 'member-1', sessionDigest: 'a'.repeat(64) };
  const { token } = grants.issue('https://nexus.example.test:443', binding);
  expect(grants.bindingFor(token, 'https://nexus.example.test:443', 'GET', '/v1/els/remote-hosts')).toEqual(binding);
  expect(grants.bindingFor(token, 'http://nexus.example.test:443', 'GET', '/v1/els/remote-hosts')).toBeUndefined();
  expect(grants.bindingFor(token, 'https://nexus.example.test:444', 'GET', '/v1/els/remote-hosts')).toBeUndefined();
  expect(grants.bindingFor(token, 'https://nexus.example.test:443', 'POST', '/v1/els/remote-hosts')).toBeUndefined();
  expect(grants.bindingFor(token, 'https://nexus.example.test:443', 'GET', '/v1/resource-ledger/pools')).toBeUndefined();
  expect(createRemoteElsCapabilities(() => now).bindingFor(token, 'https://nexus.example.test:443', 'GET', '/v1/els/remote-hosts')).toBeUndefined();
  now += 60_000;
  expect(grants.bindingFor(token, 'https://nexus.example.test:443', 'GET', '/v1/els/remote-hosts')).toBeUndefined();
});

test('trusted TLS edge binds the grant to the external origin and direct HTTP cannot consume it', async () => {
  const configDir = mkdtempSync(join(tmpdir(), 'els-edge-consent-'));
  const operatorSecret = 'synthetic-operator-proxy-secret-0123456789';
  writeFileSync(join(configDir, 'operator-secret'), operatorSecret, { mode: 0o600 });
  chmodSync(join(configDir, 'operator-secret'), 0o600);
  writeFileSync(join(configDir, 'config.json'), JSON.stringify({ operator: { enabled: true,
    proxySecretFile: join(configDir, 'operator-secret') } }));
  setElanousConfigDir(configDir);
  resetUserConfig();
  const edge = { origin: 'https://nexus.test.invalid:31415', secret: 'synthetic-edge-secret-xxxxxxxxxxxxxxxxxxxxxxxx' };
  const state = createNexusState({ nexusVersion: 'test', phase: 'test' });
  let snapshots = 0;
  let sessionActive = true;
  let revokeDuringSnapshot = false;
  const server = startNexusHttpServer({ state, registry: new TabRegistry(state), eventBus: new NexusEventBus(),
    startPort: 48000 + Math.floor(Math.random() * 1000), metaApi: { bearerToken: 'owner-fixture', noAuth: false },
    trustedTlsEdge: edge,
    membersApi: { handle: async () => undefined,
      sessionBinding: (req) => req.headers.get('cookie') === 'verified-human=1'
        ? { memberId: 'member-1', sessionDigest: 'a'.repeat(64) } : null,
      activeSessionDigest: (memberId, digest) => sessionActive && memberId === 'member-1' && digest === 'a'.repeat(64) },
    workerRegistrySnapshot: () => { snapshots++; if (revokeDuringSnapshot) sessionActive = false;
      return { at: new Date().toISOString(), maxFreshnessMs: 30_000,
      revision: 1, hosts: [], workers: [] } as unknown as ReturnType<WorkerRegistryStore['snapshot']>; },
  });
  try {
    const forwarded = { 'x-forwarded-proto': 'https', 'x-forwarded-host': 'nexus.test.invalid:31415',
      'x-elanous-tls-edge-secret': edge.secret };
    const grant = await fetch(`${server.url}/v1/els/remote-hosts/capabilities`, { method: 'POST', headers: {
      ...forwarded, 'x-elanous-operator': operatorSecret, cookie: 'verified-human=1', origin: edge.origin,
      'content-type': 'application/json' }, body: '{"consent":true}' });
    expect(grant.status).toBe(201);
    const { token } = await grant.json() as { token: string };
    expect((await fetch(`${server.url}/v1/els/remote-hosts`, { headers: { authorization: `Bearer ${token}` } })).status).toBe(401);
    expect(snapshots).toBe(0);
    expect((await fetch(`${server.url}/v1/els/remote-hosts`, { headers: { ...forwarded,
      authorization: `Bearer ${token}` } })).status).toBe(200);
    expect(snapshots).toBe(1);
    expect((await fetch(`${server.url}/v1/els/remote-hosts?other=1`, { headers: { ...forwarded,
      authorization: `Bearer ${token}` } })).status).toBe(400);
    expect(snapshots).toBe(1);
    revokeDuringSnapshot = true;
    expect((await fetch(`${server.url}/v1/els/remote-hosts`, { headers: { ...forwarded,
      authorization: `Bearer ${token}` } })).status).toBe(401);
    expect(snapshots).toBe(2);
  } finally { server.stop(); resetUserConfig(); resetElanousConfigDir();
    rmSync(configDir, { recursive: true, force: true }); }
});
