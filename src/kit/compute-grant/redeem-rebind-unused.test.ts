// CLASS-REDEEM-REBIND-UNUSED — desktops up to 0.4.24 lose their retry key when the redeem answer is cut. The same device may take its
// own seat back; nobody else may, and never once the seat was used. Each refusal below is one way a seat could be stolen.
import { Database } from 'bun:sqlite';
import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ClassBundles } from './class-bundle.js';
import { LlmKeyError, type LlmKeysClient, type ProviderKeyInfo } from './llm-keys.js';
import { makeLlmRelay } from './llm-relay.js';
import { loadGrantPolicy } from './policy.js';
import { makeGrantRelay } from './relay.js';
import { GrantStore } from './store.js';

const cleanup: Array<() => void> = [];
afterEach(() => { while (cleanup.length) cleanup.pop()!(); });
const key = (n: number) => `egr_${String(n).padStart(40, 'k')}`;
const OWNER = 'device-owner';
const until = '2099-01-01T00:00:00.000Z';

function world(o: { seats?: number; provider?: 'credit' | 'llm' | 'relay'; rebindMs?: number; bundle?: boolean } = {}) {
  let at = Date.parse('2027-01-04T00:00:00.000Z');
  const store = new GrantStore(':memory:', () => new Date(at));
  cleanup.push(() => store.close());
  const base = loadGrantPolicy();
  const policy = { ...base, relay: { ...base.relay, redeemRebindMs: o.rebindMs ?? base.relay.redeemRebindMs, redeemFailPerDevicePerMin: 100 } };
  const direct = 'openrouter';
  const keys: ProviderKeyInfo[] = [];
  const gate = { wait: null as Promise<void> | null, down: false, noMint: false, noEnable: false, onGet: null as ((n: number) => unknown) | null, gets: 0 };
  const client: LlmKeysClient = {
    async create(k) { await gate.wait; if (gate.noMint) throw new LlmKeyError('refused', true); const hash = `h${keys.length}`; keys.push({ hash, name: k.name, disabled: false, limitUsd: k.limitUsd, usageUsd: 0, expiresAt: k.expiresAt }); return { hash, key: `secret-${hash}` }; },
    async list() { return keys; },
    async get(hash) { if (gate.down) throw new Error('down'); const k = keys.find((x) => x.hash === hash); const answer = k ? { ...k } : null; await gate.onGet?.(++gate.gets); return answer; },
    async disable(hash) { keys.find((k) => k.hash === hash)!.disabled = true; },
    async enable(hash) { if (gate.noEnable) throw new Error('down'); keys.find((k) => k.hash === hash)!.disabled = false; },
  };
  const llm = makeLlmRelay({ store, policy: () => policy, llmKeysFor: async () => client, record: () => {}, now: () => at, fetch: async () => Response.json({ id: 'r', output: [] }) });
  const start = () => makeGrantRelay({ store, policy: () => policy, adapters: {}, keyFor: async () => null, peer: () => 'classroom', record: () => {}, now: () => at, llmKeysFor: async () => client, llm } as Parameters<typeof makeGrantRelay>[0]);
  let relay = start();
  const make = (provider: string) => store.createGrant({ label: 'Practice', provider, secretRef: 'sim', budgetMicros: 40e6, perSeatMicros: 2e6, expiresAt: until, allow: provider.startsWith('openrouter') ? ['llm-key'] : [], runsPerHour: 0, concurrent: 0 });
  const grant = make(o.provider === 'llm' ? direct : o.provider === 'relay' ? 'openrouter-relay' : 'sim-credit');
  const code = store.share(grant.id, o.seats ?? 1, null).code;
  let part: ReturnType<typeof make> | undefined;
  if (o.bundle) { part = make('sim-extra'); const extra = store.share(part.id, 1, null).code; new ClassBundles(store); store.db.query('INSERT INTO compute_class_bundle_members VALUES (?, ?, ?, ?)').run(code, grant.id, extra, part.id); }
  const redeem = async (n: number, install = OWNER) => {
    const r = await relay.handle(new Request('http://relay.test/v1/grant/redeem', { method: 'POST', body: JSON.stringify({ code, install, name: 'PC', redeemKey: key(n), kind: 'credit' }) }));
    const body = await r.json() as any;
    return { status: r.status, code: body.error?.code as string | undefined, seat: body.seat as string | undefined, token: body.token as string | undefined, llm: body.llm?.key as string | undefined, body };
  };
  const me = async (token: string) => (await relay.handle(new Request('http://relay.test/v1/grant/me', { headers: { authorization: `Bearer ${token}` } }))).status;
  /** Codex's own call with the class key (direct delivery) */
  const codex = async (secret: string) => (await relay.handle(new Request('http://relay.test/llm/openai/v1/responses', { method: 'POST', headers: { authorization: `Bearer ${secret}` }, body: JSON.stringify({ input: 'hi' }) }))).status;
  return { codex, restart: () => { relay = start(); }, store, grant, part, code, keys, gate, redeem, me, live: () => keys.filter((k) => !k.disabled).length, later: (ms: number) => { at += ms; } };
}
const refused = { status: 409, code: 'already-redeemed' };

for (const provider of ['credit', 'llm', 'relay'] as const) {
  test(`${provider}: the same PC with a new retry key gets its own never-used seat back`, async () => {
    const w = world({ provider });
    const lost = await w.redeem(1);
    const back = await w.redeem(2);
    expect(back).toMatchObject({ status: 200, seat: lost.seat });
    expect(w.store.seatsUsed(w.code)).toBe(1);
    expect(back.token).not.toBe(lost.token);
    expect(await w.me(lost.token!)).not.toBe(200); // what the cut answer carried is dead
    expect(await w.me(back.token!)).toBe(200);
    if (provider !== 'credit') { expect(w.live()).toBe(1); expect(back.body.llm.limit).toBe('$2.00'); }
    if (provider === 'relay') { // the 1-04 class codes: Codex holds the seat token, never a key
      expect(await w.codex(lost.token!)).not.toBe(200);
      expect(await w.codex(back.token!)).toBe(200);
      expect(await w.redeem(3)).toMatchObject(refused);
    }
  });
}

test('another PC is refused', async () => {
  const w = world(); await w.redeem(1);
  expect(await w.redeem(2, 'device-other')).toMatchObject({ status: 409, code: 'seats-full' });
});

test('ten minutes: inside yes, after no', async () => {
  const w = world(); await w.redeem(1); w.later(600_000);
  expect((await w.redeem(2)).status).toBe(200);
  w.later(1); // counted from the first redeem, a rebind does not extend it
  expect(await w.redeem(3)).toMatchObject(refused);
});

test('a token used once is never rebound', async () => {
  const w = world(); const first = await w.redeem(1);
  expect(await w.me(first.token!)).toBe(200);
  expect(await w.redeem(2)).toMatchObject(refused);
  expect(await w.me(first.token!)).toBe(200); // the owner keeps working
});

test('a key used once is never rebound — through the relay, or straight at the provider', async () => {
  const relayed = world({ provider: 'llm' }); const a = await relayed.redeem(1);
  expect(await relayed.codex(a.llm!)).toBe(200);
  expect(await relayed.redeem(2)).toMatchObject(refused);
  const outside = world({ provider: 'llm' }); await outside.redeem(1); outside.keys[0]!.usageUsd = 0.0001;
  expect(await outside.redeem(2)).toMatchObject(refused);
  expect(outside.live()).toBe(1);
  const unknown = world({ provider: 'llm' }); await unknown.redeem(1); unknown.gate.down = true;
  expect(await unknown.redeem(2)).toMatchObject(refused);
});

test('a seat the sharer stopped stays closed · a seat its PC gave back is that PC\'s again', async () => {
  const stopped = world(); const s = await stopped.redeem(1); stopped.store.revokeSeat(stopped.grant.id, s.seat!);
  expect(await stopped.redeem(2)).toMatchObject(refused);
  stopped.store.releaseSeat(s.seat!); // the app gives it back afterwards: still withdrawn
  expect(await stopped.redeem(3)).toMatchObject(refused);
  const returned = world(); const r = await returned.redeem(1); returned.store.releaseSeat(r.seat!);
  expect(await returned.redeem(2)).toMatchObject({ status: 200, seat: r.seat });
});

test('a code many people share is never rebound (PCs with the same account name have the same device id)', async () => {
  const w = world({ seats: 45 }); await w.redeem(1);
  expect(await w.redeem(2)).toMatchObject(refused);
});

test('two at once: one live key, one working token', async () => {
  const w = world({ provider: 'llm' }); await w.redeem(1);
  let open!: () => void; w.gate.wait = new Promise((go) => { open = go; });
  const both = [w.redeem(2), w.redeem(3)];
  await Bun.sleep(20); open();
  const got = await Promise.all(both);
  const ok = got.filter((g) => g.status === 200);
  expect(ok).toHaveLength(1);
  expect(w.live()).toBe(1);
  expect(await w.me(ok[0]!.token!)).toBe(200);
  expect(w.store.seatsUsed(w.code)).toBe(1);
});

test('a bundle comes back whole, or not at all when one part was used', async () => {
  const w = world({ bundle: true }); const first = await w.redeem(1);
  expect(first.body.seats).toHaveLength(2);
  const back = await w.redeem(2);
  expect(back.body.seats).toHaveLength(2);
  expect(await w.me(back.body.seats[1].token)).toBe(200);
  expect(await w.redeem(3)).toMatchObject(refused);
  expect(await w.me(back.token!)).toBe(200);
  // the 3D part alone being used holds the whole code
  const other = world({ bundle: true }); const mine = await other.redeem(1);
  expect(await other.me(mine.body.seats[1].token)).toBe(200);
  expect(await other.redeem(2)).toMatchObject(refused);
});

test('0 switches it off · the same retry key still works as before', async () => {
  const w = world({ rebindMs: 0 }); const first = await w.redeem(1);
  expect(await w.redeem(2)).toMatchObject(refused);
  expect(await w.redeem(1)).toMatchObject({ status: 200, seat: first.seat });
});

test('seats made before this version count as used', () => {
  const root = mkdtempSync(join(tmpdir(), 'grant-rebind-')); cleanup.push(() => rmSync(root, { recursive: true, force: true }));
  const path = join(root, 'grants.db');
  const old = new GrantStore(path); const g = old.createGrant({ label: 'P', provider: 'sim-credit', secretRef: 's', budgetMicros: 2e6, perSeatMicros: 2e6, expiresAt: until, allow: [], runsPerHour: 0, concurrent: 0 });
  const code = old.share(g.id, 1, null).code; old.redeem(code, OWNER, 'PC', key(1)); old.close();
  const raw = new Database(path); raw.exec('ALTER TABLE compute_grant_seats DROP COLUMN first_used_at'); raw.close();
  const now = new GrantStore(path); cleanup.push(() => now.close());
  expect(now.rebindable(code, OWNER, 600_000)).toBeNull();
  expect(now.redeem(code, OWNER, 'PC', key(2), 600_000)).toMatchObject({ ok: false, refusal: 'already-redeemed' });
});

test('the same try sent twice waits its turn: both answered, one live key, the last token works', async () => {
  const w = world({ provider: 'llm' });
  let open!: () => void; w.gate.wait = new Promise((go) => { open = go; });
  const both = [w.redeem(1), w.redeem(1)];
  await Bun.sleep(20); open();
  const [first, last] = await Promise.all(both);
  expect([first!.status, last!.status]).toEqual([200, 200]);
  expect(last!.seat).toBe(first!.seat);
  expect(w.live()).toBe(1);
  expect(await w.me(last!.token!)).toBe(200);
  expect(w.store.seatsUsed(w.code)).toBe(1);
});

test('a bundle whose key cannot be made is not half given: asked again with the same try it comes whole', async () => {
  const w = world({ provider: 'llm', bundle: true }); await w.redeem(1);
  w.gate.noMint = true;
  expect((await w.redeem(2)).status).toBe(503);
  w.gate.noMint = false; w.later(120_000);
  const back = await w.redeem(2);
  expect(back.status).toBe(200);
  expect(back.body.seats).toHaveLength(2);
  expect(back.body.missing).toHaveLength(0);
});

test('a relay restart closes every open rebind (an older relay may have served the seat meanwhile)', async () => {
  const w = world(); await w.redeem(1);
  w.restart();
  expect(await w.redeem(2)).toMatchObject(refused);
});

// Between «nothing spent» and «switched off» somebody may use the old key. `onGet(1)` runs after the first answer was read.
for (const bundle of [false, true]) {
  test(`${bundle ? 'bundle: ' : ''}the old key is spent straight at the provider between the check and the switch-off: refused, nothing refilled, the key works on`, async () => {
    const w = world({ provider: 'llm', bundle }); const first = await w.redeem(1);
    w.gate.onGet = (n) => { if (n === 1) { expect(w.keys[0]!.disabled).toBe(false); w.keys[0]!.usageUsd = 0.5; } };
    expect(await w.redeem(2)).toMatchObject(refused);
    expect(w.keys).toHaveLength(1); // no second key = no second $2
    expect(w.keys[0]).toMatchObject({ disabled: false, limitUsd: 2, usageUsd: 0.5 });
    expect(await w.me(first.token!)).toBe(200);
  });
}

test('the old key is used through the relay in that gap: refused, the key works on', async () => {
  const w = world({ provider: 'llm' }); const first = await w.redeem(1);
  w.gate.onGet = async (n) => { if (n === 1) expect(await w.codex(first.llm!)).toBe(200); };
  expect(await w.redeem(2)).toMatchObject(refused);
  expect(w.keys).toHaveLength(1);
  expect(w.keys[0]!.disabled).toBe(false);
  expect(await w.codex(first.llm!)).toBe(200);
});

test('relay delivery: the old token is used in that gap: refused, the owner is never cut off', async () => {
  const w = world({ provider: 'relay' }); const first = await w.redeem(1);
  w.gate.onGet = async () => { w.gate.onGet = null; expect(await w.codex(first.token!)).toBe(200); };
  expect(await w.redeem(2)).toMatchObject(refused);
  expect(w.keys).toHaveLength(1);
  expect(w.keys[0]!.disabled).toBe(false);
  expect(await w.codex(first.token!)).toBe(200);
});

test('the provider stops answering after the switch-off: not sure = refused, the key is switched on again', async () => {
  const w = world({ provider: 'llm' }); const first = await w.redeem(1);
  w.gate.onGet = (n) => { if (n === 1) w.gate.down = true; };
  expect(await w.redeem(2)).toMatchObject(refused);
  expect(w.keys).toHaveLength(1);
  expect(w.keys[0]!.disabled).toBe(false);
  // could not be switched on again: the owner's own try still repairs the seat, with what is left of its share
  const stuck = world({ provider: 'llm' }); await stuck.redeem(1);
  stuck.gate.noEnable = true; stuck.gate.onGet = (n) => { if (n === 1) stuck.keys[0]!.usageUsd = 0.5; };
  expect(await stuck.redeem(2)).toMatchObject(refused);
  expect(await stuck.redeem(1)).toMatchObject({ status: 200 });
  expect(stuck.live()).toBe(1);
  expect(stuck.keys.at(-1)!.limitUsd).toBe(1.5);
  expect(first.status).toBe(200);
});

test('the class is stopped in that gap: the key stays off', async () => {
  const w = world({ provider: 'llm' }); const first = await w.redeem(1);
  w.gate.onGet = async (n) => { if (n === 2) { w.gate.onGet = null; w.store.revokeSeat(w.grant.id, first.seat!); } };
  expect((await w.redeem(2)).status).not.toBe(200);
  expect(w.live()).toBe(0);
});

test('spend the provider reports only after the switch-off comes off the new key', async () => {
  const w = world({ provider: 'llm' }); await w.redeem(1);
  w.gate.onGet = (n) => { if (n === 2) w.keys[0]!.usageUsd = 0.5; }; // a call that was already running is billed late
  expect((await w.redeem(2)).status).toBe(200);
  expect(w.live()).toBe(1);
  expect(w.keys[1]!.limitUsd).toBe(1.5);
});

test('a seat stopped before withdrawals were kept apart counts as withdrawn; one already given back does not', () => {
  const root = mkdtempSync(join(tmpdir(), 'grant-withdrawn-')); cleanup.push(() => rmSync(root, { recursive: true, force: true }));
  const path = join(root, 'grants.db'), old = new GrantStore(path);
  const grant = () => old.createGrant({ label: 'P', provider: 'sim-credit', secretRef: 's', budgetMicros: 2e6, perSeatMicros: 2e6, expiresAt: until, allow: [], runsPerHour: 0, concurrent: 0 });
  const [a, b] = [grant(), grant()].map((g) => { const code = old.share(g.id, 1, null).code, r = old.redeem(code, OWNER, 'PC', key(1)); return { g, code, seat: r.ok ? r.seat.id : '' }; });
  old.stopSeat(a!.g.id, a!.seat); old.releaseSeat(b!.seat); old.close();
  const raw = new Database(path); raw.exec('ALTER TABLE compute_grant_seats DROP COLUMN withdrawn_at'); raw.close();
  const now = new GrantStore(path); cleanup.push(() => now.close());
  now.releaseSeat(a!.seat);
  expect(now.redeem(a!.code, OWNER, 'PC', key(2))).toMatchObject({ ok: false, refusal: 'already-redeemed' });
  expect(now.redeem(b!.code, OWNER, 'PC', key(2))).toMatchObject({ ok: true, seat: { id: b!.seat } });
});
