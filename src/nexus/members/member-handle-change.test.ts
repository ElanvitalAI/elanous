import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRelayAutoAppRegistrar } from '../../relay/public-app-auto-registration.js';
import { createMemberShareLink, reissueMemberShareLink } from '../../storage/member-share-link.js';
import { readMemberFileInSpace, readMemberShareObjectInSpace, writeMemberFileInSpace } from './member-file-space.js';
import { createMemberStore } from './member-store.js';
import { createMembersApi } from './members-api.js';

test('handle API reports cooldown and requests a new relay pin after change', async () => {
  let now = Date.parse('2026-01-01T00:00:00Z');
  const store = createMemberStore({ path: ':memory:', now: () => now });
  const pins: Array<{ handle: string; memberId: string }> = [];
  try {
    const member = store.register({ sub: 'api-owner', email: 'api-owner@example.test', emailVerified: true, name: 'Owner' }, { consents: { privacy: 'v1', terms: 'v1' } });
    const api = createMembersApi({ store, now: () => now, google: { redirectUri: 'https://nexus.example.test/v1/members/oauth/google/callback' } as never, successRedirectUri: 'https://nexus.example.test/', webOrigin: 'https://nexus.example.test', pinPublicHandle: (handle, memberId) => pins.push({ handle, memberId }) });
    let token = member.session.token;
    const put = (handle: string) => api.handle(new Request('https://nexus.example.test/v1/members/handle', { method: 'PUT', headers: { cookie: `__Host-elanous_member_session=${token}`, 'content-type': 'application/json' }, body: JSON.stringify({ handle }) }));
    expect((await put('apifirst'))?.status).toBe(200);
    const blocked = await put('apisecond');
    expect(blocked?.status).toBe(409);
    expect(await blocked?.json()).toEqual({ error: 'member-id-locked', availableAt: '2026-01-31T00:00:00.000Z' });
    expect(pins).toEqual([{ handle: 'apifirst', memberId: member.id }]);
    now = Date.parse('2026-01-31T00:00:00Z');
    token = store.createSession(member.id).token;
    expect((await put('apisecond'))?.status).toBe(200);
    expect(pins).toEqual([{ handle: 'apifirst', memberId: member.id }, { handle: 'apisecond', memberId: member.id }]);
  } finally { store.close(); }
});

test('relay currently rejects a changed handle with unsynchronized or conflicting pins', () => {
  const dir = mkdtempSync(join(tmpdir(), 'relay-change-'));
  const server = 'a'.repeat(64);
  const claims = new Map([['oldname', 'owner']]);
  const policy = { trustedHostKeys: new Map([[server, 'k'.repeat(43)]]), hostOwnerMemberIds: new Map([[server, 'owner']]), publicDispatchRoutes: new Map(), publicReadableApps: new Set<string>(), publicVisitorWritePolicies: [], publicHandleClaimOwners: claims };
  try {
    const registrar = createRelayAutoAppRegistrar({ file: join(realpathSync(dir), 'pins.json'), domain: 'elanous.app', staticPolicy: () => policy, apply: () => {} });
    registrar.pinHandle(server, 'owner', { user: 'oldname', memberId: 'owner' });
    expect(() => registrar.pinHandle(server, 'owner', { user: 'newname', memberId: 'owner' })).toThrow('auto handle pin member has not claimed the handle');
    claims.set('newname', 'owner');
    expect(() => registrar.pinHandle(server, 'owner', { user: 'newname', memberId: 'owner' })).toThrow('auto handle pin server already routes a handle');
    claims.delete('oldname');
    registrar.pinHandle(server, 'owner', { user: 'newname', memberId: 'owner' });
    expect(registrar.queryHandlePin(server, 'owner', { user: 'oldname', memberId: 'owner' })).toBe(false);
    expect(registrar.queryHandlePin(server, 'owner', { user: 'newname', memberId: 'owner' })).toBe(true);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('reclaimed handle permits new file access without reviving old share', () => {
  const dir = mkdtempSync(join(tmpdir(), 'handle-reclaim-'));
  let now = Date.parse('2026-01-01T00:00:00Z');
  const store = createMemberStore({ path: join(dir, 'members.sqlite'), now: () => now });
  let state: Record<string, unknown> | null = null;
  const ledger = {
    load: () => state ? structuredClone(state) : null,
    update<T>(mutate: (value: Record<string, unknown> | null) => { newState: Record<string, unknown>; result: T }): T {
      const result = mutate(state ? structuredClone(state) : null);
      state = structuredClone(result.newState);
      return result.result;
    },
  };
  try {
    const member = store.register({ sub: 'reclaim-owner', email: 'reclaim@example.test', emailVerified: true, name: 'Owner' }, { consents: { privacy: 'v1', terms: 'v1' } });
    const storageConfig = { provider: 'local' as const, localDir: join(dir, 'storage'), bucket: 'private', publicBucket: 'public', prefix: 'test' };
    store.claimHandle(member.id, 'firsthandle');
    const access = { memberStore: store, storageConfig, authenticatedMemberId: member.id, handle: 'firsthandle', visibility: 'private' as const, relPath: 'old.txt' };
    const receipt = writeMemberFileInSpace({ ...access, body: 'old' });
    const share = createMemberShareLink(ledger, receipt.objectKey, { ownerMemberId: member.id, generation: receipt.generation!, now, ttlMs: 100 * 24 * 60 * 60 * 1000 });
    now += 30 * 24 * 60 * 60 * 1000;
    store.claimHandle(member.id, 'secondhandle');
    now += 30 * 24 * 60 * 60 * 1000;
    store.claimHandle(member.id, 'firsthandle');
    const newAccess = { ...access, relPath: 'new.txt' };
    const newReceipt = writeMemberFileInSpace({ ...newAccess, body: 'new' });
    const localPath = join(dir, 'read.txt');
    readMemberFileInSpace({ ...newAccess, localPath });
    expect(readFileSync(localPath, 'utf8')).toBe('new');
    expect(() => readMemberShareObjectInSpace({ memberStore: store, storageConfig, ledger, token: share.token, authenticatedMemberId: member.id, now, localPath })).toThrow(/severed/);
    const simultaneous = createMemberShareLink(ledger, newReceipt.objectKey, { ownerMemberId: member.id, generation: newReceipt.generation!, now });
    expect(() => readMemberShareObjectInSpace({ memberStore: store, storageConfig, ledger, token: simultaneous.token, authenticatedMemberId: member.id, now, localPath })).toThrow(/severed/);
    now += 1;
    const reissued = reissueMemberShareLink(ledger, share.token, { ownerMemberId: member.id, now });
    expect(() => readMemberShareObjectInSpace({ memberStore: store, storageConfig, ledger, token: reissued.token, authenticatedMemberId: member.id, now, localPath })).toThrow(/severed/);
    const twiceReissued = reissueMemberShareLink(ledger, reissued.token, { ownerMemberId: member.id, now });
    expect(() => readMemberShareObjectInSpace({ memberStore: store, storageConfig, ledger, token: twiceReissued.token, authenticatedMemberId: member.id, now, localPath })).toThrow(/severed/);
    const newShare = createMemberShareLink(ledger, newReceipt.objectKey, { ownerMemberId: member.id, generation: newReceipt.generation!, now });
    readMemberShareObjectInSpace({ memberStore: store, storageConfig, ledger, token: newShare.token, authenticatedMemberId: member.id, now, localPath });
    expect(readFileSync(localPath, 'utf8')).toBe('new');
  } finally { store.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('member API retry replaces the registrar pin after the relay authorizes the changed handle', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'relay-api-change-'));
  let now = Date.parse('2026-01-01T00:00:00Z');
  const store = createMemberStore({ path: ':memory:', now: () => now });
  try {
    const member = store.register({ sub: 'relay-api-owner', email: 'relay-api@example.test', emailVerified: true, name: 'Owner' }, { consents: { privacy: 'v1', terms: 'v1' } });
    const server = 'b'.repeat(64);
    const claims = new Map([['relayfirst', member.id]]);
    const policy = { trustedHostKeys: new Map([[server, 'k'.repeat(43)]]), hostOwnerMemberIds: new Map([[server, member.id]]), publicDispatchRoutes: new Map(), publicReadableApps: new Set<string>(), publicVisitorWritePolicies: [], publicHandleClaimOwners: claims };
    const registrar = createRelayAutoAppRegistrar({ file: join(realpathSync(dir), 'pins.json'), domain: 'elanous.app', staticPolicy: () => policy, apply: () => {} });
    const api = createMembersApi({ store, now: () => now, google: { redirectUri: 'https://nexus.example.test/v1/members/oauth/google/callback' } as never, successRedirectUri: 'https://nexus.example.test/', webOrigin: 'https://nexus.example.test', pinPublicHandle: (handle, memberId) => registrar.pinHandle(server, memberId, { user: handle, memberId }) });
    let token = member.session.token;
    const put = (handle: string) => api.handle(new Request('https://nexus.example.test/v1/members/handle', { method: 'PUT', headers: { cookie: `__Host-elanous_member_session=${token}`, 'content-type': 'application/json' }, body: JSON.stringify({ handle }) }));
    expect((await put('relayfirst'))?.status).toBe(200);
    expect(registrar.queryHandlePin(server, member.id, { user: 'relayfirst', memberId: member.id })).toBe(true);
    now += 30 * 24 * 60 * 60 * 1000;
    token = store.createSession(member.id).token;
    expect((await put('relaysecond'))?.status).toBe(200);
    expect(registrar.queryHandlePin(server, member.id, { user: 'relayfirst', memberId: member.id })).toBe(true);
    expect(registrar.queryHandlePin(server, member.id, { user: 'relaysecond', memberId: member.id })).toBe(false);

    // Relay claim policy is published independently of the member database.
    claims.delete('relayfirst');
    claims.set('relaysecond', member.id);
    expect((await put('relaysecond'))?.status).toBe(200);
    expect(registrar.queryHandlePin(server, member.id, { user: 'relayfirst', memberId: member.id })).toBe(false);
    expect(registrar.queryHandlePin(server, member.id, { user: 'relaysecond', memberId: member.id })).toBe(true);
  } finally { store.close(); rmSync(dir, { recursive: true, force: true }); }
});
