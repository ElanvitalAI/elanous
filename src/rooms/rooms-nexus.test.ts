// ROOMS-LEDGER-P0 — the daemon wiring: member session cookie → org spaces from the org ledger; owner bearer → personal.
import { describe, expect, test } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createNexusRoomsApi } from './rooms-nexus.js';

const members: Record<string, { id: string; name: string }> = { 'tok-alice': { id: 'm_alice', name: 'Alice' }, 'tok-bob': { id: 'm_bob', name: 'Bob' }, 'tok-mal': { id: 'm_mal', name: 'Mallory' } };
const orgs: Record<string, { id: string; displayName: string; status: string }[]> = {
  m_alice: [{ id: 'org_acme', displayName: 'Acme', status: 'active' }],
  m_bob: [{ id: 'org_acme', displayName: 'Acme', status: 'active' }],
  m_mal: [{ id: 'org_globex', displayName: 'Globex', status: 'active' }, { id: 'org_acme', displayName: 'Acme', status: 'suspended' }],
};

describe('nexus rooms wiring', () => {
  const mails: string[] = [];
  const api = createNexusRoomsApi({
    dir: mkdtempSync(join(tmpdir(), 'rooms-nexus-')),
    isOwner: (req) => req.headers.get('authorization') === 'Bearer owner',
    memberForSession: (token) => members[token] ?? null,
    orgsForMember: (id) => orgs[id] ?? [],
    postMail: (e) => { mails.push(`${e.from}->${e.to}`); },
  });
  const call = async (who: string, method: string, path: string, body?: unknown) => {
    const headers: Record<string, string> = who === 'owner' ? { authorization: 'Bearer owner' } : who ? { cookie: `x=1; __Host-elanous_member_session=${who}` } : {};
    const res = (await api.handle(new Request(`http://n${path}`, { method, headers, ...(body ? { body: JSON.stringify(body) } : {}) })))!;
    return { status: res.status, body: await res.json() as Record<string, any> };
  };
  test('org members share a room; a member whose only Acme membership is suspended cannot see it', async () => {
    const home = await call('tok-alice', 'GET', '/v1/rooms');
    expect(home.body.spaces).toEqual([{ id: 'personal:m_alice', name: 'Personal' }, { id: 'org:org_acme', name: 'Acme' }]);
    const room = await call('tok-alice', 'POST', '/v1/rooms', { space: 'org:org_acme', title: 'Acme launch' });
    const id = room.body.room.id as string;
    expect((await call('tok-bob', 'POST', `/v1/rooms/${id}/messages`, { body: 'hi from Bob' })).status).toBe(200);
    const page = await call('tok-alice', 'GET', `/v1/rooms/${id}/messages?after=0`);
    expect(page.body.messages.map((m: { fromName: string; body: string }) => `${m.fromName}: ${m.body}`)).toEqual(['Bob: hi from Bob']);
    expect((await call('tok-mal', 'GET', `/v1/rooms/${id}/messages`)).status).toBe(404);
    expect((await call('tok-mal', 'POST', '/v1/rooms', { space: 'org:org_acme', title: 'x' })).status).toBe(403);
    expect((await call('', 'GET', '/v1/rooms')).status).toBe(401);
    expect((await call('tok-unknown', 'GET', '/v1/rooms')).status).toBe(401);
    // A member is never the operator: posting as an agent is refused.
    await call('tok-alice', 'POST', `/v1/rooms/${id}/agents`, { agent: 'seat:TC' });
    expect((await call('tok-alice', 'POST', `/v1/rooms/${id}/messages`, { body: 'x', as: 'seat:TC' })).status).toBe(403);
  });
  test('the owner bearer is a personal space and the operator; a seat mention becomes a pointer mail from ROOMS', async () => {
    const home = await call('owner', 'GET', '/v1/rooms');
    expect(home.body.spaces).toEqual([{ id: 'personal:owner', name: 'Personal' }]);
    expect(home.body.rooms).toEqual([]);
    const room = await call('owner', 'POST', '/v1/rooms', { space: 'personal:owner', title: 'Ops' });
    const id = room.body.room.id as string;
    await call('owner', 'POST', `/v1/rooms/${id}/agents`, { agent: 'seat:TC' });
    await call('owner', 'POST', `/v1/rooms/${id}/messages`, { body: '@seat:TC please look' });
    for (let i = 0; i < 50 && !mails.length; i++) await new Promise((r) => setTimeout(r, 10));
    expect(mails).toEqual(['ROOMS->TC']);
    expect((await call('owner', 'POST', `/v1/rooms/${id}/messages`, { body: 'looked', as: 'seat:TC' })).status).toBe(200);
  });
});
