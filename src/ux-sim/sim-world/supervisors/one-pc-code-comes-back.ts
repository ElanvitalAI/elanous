// ONE-PC-CODE-COMES-BACK — a PC that gives its code back in the app and puts it in again gets its own seat, with what it spent still on it.
// Real store, grant door and AI relay. Only the provider is made up: it counts each key's use and refuses past the key's limit.
import { join } from 'node:path';
import { openRouterKeysClient } from '../../../kit/compute-grant/llm-keys.js';
import { makeLlmRelay } from '../../../kit/compute-grant/llm-relay.js';
import { parseGrantPolicy } from '../../../kit/compute-grant/policy.js';
import { makeGrantRelay } from '../../../kit/compute-grant/relay.js';
import { GrantStore } from '../../../kit/compute-grant/store.js';
import type { SimWorldScenario } from '../types.js';

const API = 'https://provider.test/api/v1', CENT = 0.01;
type Key = { hash: string; name: string; key: string; limit: number; usage: number; disabled: boolean };

function world(path: string) {
  const made: Key[] = [], state = { switchOffFails: false }, now = () => Date.parse('2026-12-25T00:00:00Z');
  const fetch = async (url: string, init: RequestInit): Promise<Response> => {
    const where = new URL(url).pathname;
    if (where.startsWith('/api/v1/keys')) {
      if (init.method === 'POST') {
        const b = JSON.parse(String(init.body)) as { name: string; limit: number }, n = made.length + 1;
        const k = { hash: `h${n}`, name: b.name, key: `made-up-${n}`, limit: b.limit, usage: 0, disabled: false };
        made.push(k);
        return Response.json({ data: k, key: k.key }, { status: 201 });
      }
      const one = made.find(k => where.endsWith(`/${k.hash}`));
      if (!one) return Response.json({ data: made });
      if (init.method === 'PATCH') {
        if (state.switchOffFails) return Response.json({ error: { message: 'down' } }, { status: 503 });
        one.disabled = !!(JSON.parse(String(init.body)) as { disabled?: boolean }).disabled;
      }
      return Response.json({ data: one });
    }
    const k = made.find(x => new Headers(init.headers).get('authorization') === `Bearer ${x.key}`);
    if (!k || k.disabled) return Response.json({ error: { message: 'no' } }, { status: 401 });
    if (k.usage + CENT > k.limit + 1e-9) return Response.json({ error: { message: 'Key limit exceeded' } }, { status: 402 });
    k.usage += CENT;
    return new Response('data: ok\n\n', { headers: { 'content-type': 'text/event-stream' } });
  };
  const policy = parseGrantPolicy({ llm_keys: { openrouter: { management_secret: 'sim', api_base: API, key_name_prefix: 'sim', max_per_seat_usd: 5, delivery: 'relay',
    relay_surfaces: { openai: { upstream: 'https://provider.test/api', paths: ['v1/responses'], auth: 'bearer' } },
    codex: { provider_id: 'c', env_key: 'T', model: 'sim/model', wire_api: 'responses' } } } });
  const client = openRouterKeysClient('sim', { apiBase: API, fetch });
  let store = new GrantStore(path, () => new Date(now()));
  // The class budget is ten shares, so only the seat's own share can stop a PC that keeps coming back.
  const grant = store.createGrant({ label: 'One PC', provider: 'openrouter', secretRef: 'sim', budgetMicros: 1_000_000, perSeatMicros: 100_000, expiresAt: '2027-01-05T00:00:00Z', allow: ['llm-key'], runsPerHour: 0, concurrent: 0 });
  const code = store.share(grant.id, 1, null).code;
  const up = () => {
    const llm = makeLlmRelay({ store, policy: () => policy, llmKeysFor: async () => client, record: () => {}, fetch, now });
    const door = makeGrantRelay({ store, policy: () => policy, adapters: {}, keyFor: async () => null, llmKeysFor: async () => client, llm, now, peer: () => 'sim', record: () => {} });
    return { llm, door };
  };
  let on = up(), tries = 0;
  const post = async (route: string, body: unknown, token = '') => {
    const r = await on.door.handle(new Request(`http://relay.test${route}`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify(body) }));
    const b = await r.json() as { token?: string; seat?: string; error?: { code: string } };
    return { said: r.status === 200 ? 'ok' : b.error?.code ?? String(r.status), token: b.token ?? '', seat: b.seat ?? '' };
  };
  return {
    made, state, get store() { return store; }, grant,
    restart: () => { store.close(); store = new GrantStore(path, () => new Date(now())); on = up(); },
    /** Every try carries a new retry key, as the app does after it gave the code back. */
    put: (pc: string) => post('/v1/grant/redeem', { code, install: `install-${pc}-0000`, name: pc, redeemKey: `egr_${String(++tries).padStart(40, '0')}` }),
    giveBack: (token: string) => post('/v1/grant/release', {}, token),
    ask: async (token: string) => (await on.llm.handle(new Request('http://relay.test/llm/openai/v1/responses', { method: 'POST', headers: { authorization: `Bearer ${token}` }, body: JSON.stringify({ model: 'sim/model', input: 'hi' }) })))!.status,
    cents: () => Math.round(made.reduce((sum, k) => sum + k.usage, 0) / CENT),
    live: () => made.filter(k => !k.disabled).length,
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ONE-PC-CODE-COMES-BACK',
  title: 'A PC that gave its one-PC code back gets the same seat again and never a new share',
  async run(ctx) {
    const seen: Record<string, unknown> = {}, open: Array<{ store: GrantStore }> = [];
    const start = (name: string) => { const w = world(join(ctx.universeRoot, `${name}.db`)); open.push(w); return w; };
    try {
      // Off and on again, over and over: three questions each time, a share of ten.
      const a = start('again'), limits: number[] = [], answers: number[] = [], said: string[] = [], seats = new Set<string>();
      for (let round = 0; round < 6; round++) {
        const on = await a.put('a');
        said.push(on.said);
        if (on.said !== 'ok') continue;
        seats.add(on.seat);
        limits.push(Math.round(a.made.at(-1)!.limit / CENT));
        for (let i = 0; i < 3; i++) answers.push(await a.ask(on.token));
        if (round === 1) { a.restart(); }
        await a.giveBack(on.token);
      }
      seen.again = { said, limits, answered: answers.filter(s => s === 200).length, refused: answers.filter(s => s === 402).length, cents: a.cents(), seats: seats.size, rows: a.store.seats(a.grant.id).length, live: a.live() };

      // Another PC may take the place only while nobody holds it.
      const b = start('place'), first = await b.put('a'), taken = await b.put('b');
      await b.giveBack(first.token);
      const other = await b.put('b'), late = await b.put('a');
      seen.place = { taken: taken.said, other: other.said, late: late.said, oldToken: await b.ask(first.token) };

      // A seat the sharer withdrew stays withdrawn, also when the app gives it back afterwards and the relay starts again.
      const c = start('withdrawn'), held = await c.put('a');
      await c.ask(held.token);
      c.store.revokeSeat(c.grant.id, held.seat);
      const gaveBack = await c.giveBack(held.token), after = await c.put('a');
      c.restart();
      seen.withdrawn = { gaveBack: gaveBack.said, after: after.said, afterRestart: (await c.put('a')).said, cents: c.cents(), live: c.live() };

      // The key could not be switched off: the place is not free yet, and no second key is made. Asked again later, it is.
      const d = start('key'), one = await d.put('a');
      await d.ask(one.token);
      d.state.switchOffFails = true;
      const stuck = await d.giveBack(one.token), early = await d.put('a'), keysThen = d.made.length;
      d.state.switchOffFails = false;
      const done = await d.giveBack(one.token), back = await d.put('a');
      seen.key = { stuck: stuck.said, early: early.said, keysThen, done: done.said, back: back.said, limit: Math.round(d.made.at(-1)!.limit / CENT), live: d.live() };

      ctx.recorder.event('one-pc-code', seen);
      const want = {
        again: { said: ['ok', 'ok', 'ok', 'ok', 'seat-cap-reached', 'seat-cap-reached'], limits: [10, 7, 4, 1], answered: 10, refused: 2, cents: 10, seats: 1, rows: 1, live: 0 },
        place: { taken: 'seats-full', other: 'ok', late: 'seats-full', oldToken: 403 },
        withdrawn: { gaveBack: 'ok', after: 'already-redeemed', afterRestart: 'already-redeemed', cents: 1, live: 0 },
        key: { stuck: 'release-incomplete', early: 'already-redeemed', keysThen: 1, done: 'ok', back: 'ok', limit: 9, live: 1 },
      };
      return JSON.stringify(seen) === JSON.stringify(want) ? { ok: true } : { ok: false, reason: 'one-pc-code', diff: JSON.stringify(seen) };
    } finally { for (const w of open) w.store.close(); }
  },
}];
