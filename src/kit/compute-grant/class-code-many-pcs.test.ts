// CLASS-CODE-MANY-PCS (대표 12-24): a class code may be put on several PCs or moved to another one. They spend ONE share together,
// and no number of PCs makes that share larger. A code of one seat stays on one PC as before.
import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openRouterKeysClient } from './llm-keys.js';
import { makeLlmRelay } from './llm-relay.js';
import { parseGrantPolicy } from './policy.js';
import { badge, makeGrantRelay } from './relay.js';
import { GrantStore } from './store.js';

const API = 'https://openrouter.test/api/v1', PRICE = 0.01;
type Key = { hash: string; name: string; key: string; limit: number; usage: number; disabled: boolean };

function world(seats = 100, o: { delivery?: 'relay' | 'key'; mintMs?: number; db?: string } = {}) {
  const now = () => Date.parse('2027-01-04T03:30:00Z'), made: Key[] = [];
  const fetch = async (url: string, init: RequestInit): Promise<Response> => {
    const auth = new Headers(init.headers).get('authorization') ?? '', path = new URL(url).pathname;
    if (path.startsWith('/api/v1/keys')) {
      if (init.method === 'POST') {
        if (o.mintMs) await Bun.sleep(o.mintMs);
        const b = JSON.parse(String(init.body)), n = made.length + 1;
        const k = { hash: `h${n}`, name: b.name, key: `sk-or-v1-FAKE${n}`, limit: b.limit, usage: 0, disabled: false }; made.push(k);
        return Response.json({ data: k, key: k.key }, { status: 201 });
      }
      const one = made.find(k => path.endsWith(`/${k.hash}`));
      if (!one) return Response.json({ data: made });
      if (init.method === 'PATCH') one.disabled = !!JSON.parse(String(init.body)).disabled;
      return Response.json({ data: one });
    }
    const k = made.find(x => auth === `Bearer ${x.key}`);
    if (!k || k.disabled) return Response.json({ error: { message: 'no' } }, { status: 401 });
    if (k.usage + PRICE > k.limit + 1e-9) return Response.json({ error: { message: 'Key limit exceeded' } }, { status: 402 });
    k.usage += PRICE;
    return new Response('data: ok\n\n', { headers: { 'content-type': 'text/event-stream' } });
  };
  const policy = parseGrantPolicy({ llm_keys: { openrouter: { management_secret: 'mgmt', api_base: API, key_name_prefix: 'eln-class', max_per_seat_usd: 5, delivery: o.delivery ?? 'relay',
    relay_surfaces: { openai: { upstream: 'https://openrouter.test/api', paths: ['v1/responses'], auth: 'bearer' } },
    codex: { provider_id: 'c', env_key: 'T', model: 'openai/gpt-5-mini', wire_api: 'responses' } } } });
  let store = new GrantStore(o.db ?? ':memory:', () => new Date(now()));
  const client = openRouterKeysClient('mgmt', { apiBase: API, fetch });
  const grant = store.createGrant({ label: 'Class', provider: 'openrouter', secretRef: 'mgmt', budgetMicros: 100_000, perSeatMicros: 100_000, expiresAt: '2027-01-05T14:59:59.000Z', allow: ['llm-key'], runsPerHour: 0, concurrent: 0 });
  const code = store.share(grant.id, seats, null).code;
  const up = () => {
    const llm = makeLlmRelay({ store, policy: () => policy, llmKeysFor: async () => client, record: () => {}, fetch, now });
    return { llm, door: makeGrantRelay({ store, policy: () => policy, llmKeysFor: async () => client, llm, now, peer: () => '10.0.0.1', record: () => {}, audit: () => {} } as never) };
  };
  let on = up();
  const post = async (path: string, body: unknown, token?: string) => {
    const r = await on.door.handle(new Request(`http://relay.test${path}`, { method: 'POST', headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) }));
    return { status: r!.status, body: await r!.json() as { token?: string; seat?: string; error?: { code: string } } };
  };
  return {
    get store() { return store; }, grant, code, made, restart: () => { if (o.db) store = new GrantStore(o.db, () => new Date(now())); on = up(); },
    redeem: (pc: string, tryNo = 1) => post('/v1/grant/redeem', { code, install: `install-${pc}-0000`, name: pc, redeemKey: `egr_${pc.padEnd(8, 'x')}${String(tryNo).padStart(32, '0')}` }),
    release: (token: string) => post('/v1/grant/release', {}, token),
    ask: async (token: string) => (await on.llm.handle(new Request('http://relay.test/llm/openai/v1/responses', { method: 'POST', headers: { authorization: `Bearer ${token}` }, body: JSON.stringify({ model: 'openai/gpt-5-mini', input: 'hi' }) })))!.status,
    spent: () => Math.round(made.reduce((s, k) => s + k.usage, 0) * 100) / 100,
    live: () => made.filter(k => !k.disabled).length,
  };
}

describe('CLASS-CODE-MANY-PCS', () => {
  test('two PCs use one code at the same time and spend one share', async () => {
    const w = world(), a = await w.redeem('a'), b = await w.redeem('b');
    expect([a.status, b.status]).toEqual([200, 200]);
    expect(w.made.map(k => k.limit)).toEqual([0.1]);
    const said: number[] = [];
    for (let i = 0; i < 8; i++) said.push(await w.ask(a.body.token!), await w.ask(b.body.token!));
    expect(said.filter(s => s === 200)).toHaveLength(10);
    expect(w.spent()).toBe(0.1);
    expect([await w.ask(a.body.token!), await w.ask(b.body.token!)]).toEqual([402, 402]);
    expect((await w.redeem('c')).status).not.toBe(500);
    expect(w.spent()).toBe(0.1);
  });

  test('taking the code off one PC moves what is left to the other, and coming back adds nothing', async () => {
    const w = world(), a = await w.redeem('a');
    for (let i = 0; i < 3; i++) await w.ask(a.body.token!);
    expect((await w.release(a.body.token!)).status).toBe(200);
    const b = await w.redeem('b');
    expect(b.status).toBe(200);
    expect(w.made.at(-1)!.limit).toBe(0.07);
    expect(await w.ask(a.body.token!)).toBe(403);
    const back = await w.redeem('a', 2);
    expect(back.status).toBe(200);
    expect([await w.ask(back.body.token!), await w.ask(b.body.token!)]).toEqual([200, 200]);
    expect(w.live()).toBe(1);
    for (let i = 0; i < 9; i++) await w.ask(b.body.token!);
    expect(w.spent()).toBe(0.1);
  });

  test('the PC whose key paid leaves: the other goes on', async () => {
    const w = world(), a = await w.redeem('a'), b = await w.redeem('b');
    await w.ask(b.body.token!);
    await w.release(a.body.token!);
    expect(await w.ask(b.body.token!)).toBe(200);
    expect(w.live()).toBe(1);
    expect(w.made.at(-1)!.limit).toBe(0.09);
  });

  test('the app put in again on the same PC, and the relay started again', async () => {
    const w = world(), a = await w.redeem('a');
    await w.ask(a.body.token!);
    const again = await w.redeem('a', 2);
    expect(again.status).toBe(200);
    w.restart();
    expect(await w.ask(again.body.token!)).toBe(200);
    expect([w.live(), w.spent()]).toEqual([1, 0.02]);
    const g = w.store.grant(w.grant.id)!, seat = w.store.seats(g.id)[0]!;
    expect(badge(w.store, g, seat).leftMicros).toBeLessThanOrEqual(100_000);
  });

  test('two PCs put the code on at the same moment while the provider is slow: one key, one share', async () => {
    const w = world(100, { mintMs: 30 }), both = await Promise.all([w.redeem('a'), w.redeem('b')]);
    const tokens: string[] = [];
    for (const [i, r] of both.entries()) tokens.push((r.status === 200 ? r : await w.redeem(i ? 'b' : 'a')).body.token!);
    const said = await Promise.all(Array.from({ length: 16 }, (_, i) => w.ask(tokens[i % 2]!)));
    expect(said.filter(s => s === 200)).toHaveLength(10);
    expect([w.live(), w.spent()]).toEqual([1, 0.1]);
  });

  test('the relay started again from its file on disk still knows what was spent', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'many-pcs-'));
    try {
      const w = world(100, { db: join(dir, 'g.db') }), a = await w.redeem('a'), b = await w.redeem('b');
      for (let i = 0; i < 4; i++) await w.ask(a.body.token!);
      w.restart();
      const said: number[] = [];
      for (let i = 0; i < 8; i++) said.push(await w.ask(b.body.token!));
      expect(said.filter(s => s === 200)).toHaveLength(6);
      expect([w.live(), w.spent()]).toEqual([1, 0.1]);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  test('a code that hands the key itself to the PC: another PC never switches off the key in use', async () => {
    const w = world(100, { delivery: 'key' });
    expect((await w.redeem('a')).status).toBe(200);
    expect((await w.redeem('b')).status).not.toBe(200);
    expect([w.made.length, w.live()]).toEqual([1, 1]);
  });

  test('a place the sharer withdrew stays withdrawn, and a code of one seat stays on one PC', async () => {
    const w = world(), a = await w.redeem('a');
    w.store.revokeSeat(w.grant.id, a.body.seat!);
    expect((await w.redeem('a', 2)).status).not.toBe(200);
    const one = world(1);
    expect((await one.redeem('a')).status).toBe(200);
    expect((await one.redeem('b')).body.error?.code).toBe('seats-full');
  });
});
