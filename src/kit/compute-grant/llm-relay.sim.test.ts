// GRANT-CLASS-LLM-ALL-TOOLS sim (COMPUTE-GRANT §9i) — the class LLM relay: a fake OpenRouter (provisioning ⊕ the Responses /
// Messages / models endpoints, each enforcing a key's limit and switch), students' tools calling with only their seat token, and
// the seat key never leaving the relay. No shadow mode: these scenes, then a live call through the relay.
import { describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readSeats, redeemCode, releaseSeat, runImageOnSeat } from './client.js';
import { applyClassLlm, codexConfigPath, codexEnvPath } from './codex-setup.js';
import { openRouterKeysClient } from './llm-keys.js';
import { makeGrantRelay } from './relay.js';
import { makeLlmRelay, relayToolSetup, type LlmRelayAudit } from './llm-relay.js';
import { loadGrantPolicy, parseGrantPolicy, pickClassModel } from './policy.js';
import { Command } from 'commander';
import { getUserConfig, runWithUserConfigSnapshot } from '../../user-config/reader.js';
import { createClassGrant, registerGrantVersions } from './cli.js';
import { GrantStore } from './store.js';
import { runSimWorldPackInProcess } from '../../ux-sim/sim-world/kernel.js';

const MGMT = 'sk-or-v1-MGMTSIMKEY0123456789abcdefSECRET';
const API = 'https://openrouter.test/api/v1';
const RELAY = 'http://relay.test';
const surfaces = {
  openai: { upstream: 'https://openrouter.test/api', paths: ['v1/responses', 'v1/models'], auth: 'bearer' },
  anthropic: { upstream: 'https://openrouter.test/api', paths: ['v1/messages', 'v1/messages/count_tokens', 'v1/models'], auth: 'bearer', models_shape: 'anthropic', models_match: 'claude|anthropic' },
};
const policyFor = (extra: Record<string, unknown> = {}) => parseGrantPolicy({
  // 출처: 내부 문서 `COMPUTE-GRANT` §9i sim fixture
  llm_keys: { openrouter: { management_secret: 'mgmt', api_base: API, key_name_prefix: 'eln-class', max_per_seat_usd: 5, delivery: 'relay', relay_surfaces: surfaces, ...extra,
    codex: { provider_id: 'elanous-class', env_key: 'ELANOUS_CLASS_TOKEN', model: 'openai/gpt-5-mini', wire_api: 'responses' } } },
});

function fakeOpenRouter(stream?: ReadableStream) {
  type K = { hash: string; name: string; key: string; limit: number; usage: number; disabled: boolean };
  const keys: K[] = [];
  const inference: Array<{ path: string; auth: string; body: string }> = [];
  let n = 0;
  let echo = false;
  let refusal: { status: number; message: string } | undefined;
  const fetch = async (url: string, init: RequestInit): Promise<Response> => {
    const h = new Headers(init.headers);
    const auth = h.get('authorization') ?? (h.get('x-api-key') ? `Bearer ${h.get('x-api-key')}` : '');
    const u = new URL(url);
    if (u.pathname.startsWith('/api/v1/keys')) {
      if (auth !== `Bearer ${MGMT}`) return new Response('bad mgmt', { status: 401 });
      const path = u.pathname.replace('/api/v1/keys', '');
      const body = init.body ? JSON.parse(String(init.body)) : {};
      if (init.method === 'POST') {
        const k: K = { hash: `h${++n}`, name: body.name, key: `sk-or-v1-SEAT${n}xxxxxxxxxxxxxxxxxxxxxx${n}`, limit: body.limit, usage: 0, disabled: false };
        keys.push(k);
        return Response.json({ data: { hash: k.hash, name: k.name, limit: k.limit, usage: 0, disabled: false }, key: k.key }, { status: 201 });
      }
      if (init.method === 'GET' && path === '') return Response.json({ data: keys.map(({ key: _k, ...r }) => r) });
      const one = keys.find((k) => `/${k.hash}` === path);
      if (!one) return new Response('nf', { status: 404 });
      if (init.method === 'PATCH') { one.disabled = !!body.disabled; return Response.json({ data: { hash: one.hash } }); }
      const { key: _k, ...rest } = one; return Response.json({ data: rest });
    }
    const k = keys.find((x) => auth === `Bearer ${x.key}`);
    inference.push({ path: u.pathname, auth, body: init.body ? new TextDecoder().decode(init.body as ArrayBuffer) : '' });
    if (echo) return new Response(`upstream says: bad header ${auth}`, { status: 500 });
    if (refusal) return Response.json({ error: { message: refusal.message } }, { status: refusal.status });
    if (!k) return Response.json({ error: { message: 'No auth credentials found' } }, { status: 401 });
    if (k.disabled) return Response.json({ error: { message: 'key disabled' } }, { status: 403 });
    if (u.pathname === '/api/v1/models') return Response.json({ data: [{ id: 'anthropic/claude-haiku-4.5', name: 'Claude Haiku', created: 1760000000 }, { id: 'openai/gpt-5-mini', name: 'GPT-5 mini' }, { id: 'google/gemini-3-flash', name: 'Gemini' }] });
    if (k.usage + 0.01 > k.limit) return Response.json({ error: { message: 'Key limit exceeded' } }, { status: 402 });
    k.usage += 0.01;
    if (u.pathname === '/api/v1/responses') {
      if (stream) return new Response(stream, { headers: { 'content-type': 'text/event-stream' } });
      const sse = new ReadableStream({ start(c) { for (const e of ['event: response.created\ndata: {"type":"response.created"}\n\n', 'event: response.completed\ndata: {"type":"response.completed"}\n\n']) c.enqueue(new TextEncoder().encode(e)); c.close(); } });
      return new Response(sse, { status: 200, headers: { 'content-type': 'text/event-stream' } });
    }
    if (u.pathname === '/api/v1/messages') return Response.json({ type: 'message', role: 'assistant', content: [{ type: 'text', text: 'hi' }] });
    // CLASS-IMAGE-RELAY — the Images API answers one picture as base64 (PNG bytes) with its cost
    if (u.pathname === '/api/v1/images') return Response.json({ created: 1, data: [{ b64_json: Buffer.concat([Buffer.from([0x89]), Buffer.from('PNG\r\n'), Buffer.alloc(40, 3)]).toString('base64'), media_type: 'image/png' }], usage: { cost: 0.039 } });
    return new Response('nf', { status: 404 });
  };
  return { fetch, keys, inference, echo: (on: boolean) => { echo = on; }, refuse: (value: typeof refusal) => { refusal = value; } };
}

function world(opts: { policy?: ReturnType<typeof policyFor>; perSeat?: number; stream?: ReadableStream } = {}) {
  let clock = Date.parse('2027-01-04T01:00:00Z');
  const now = () => clock;
  const or = fakeOpenRouter(opts.stream);
  const store = new GrantStore(':memory:', () => new Date(now()));
  const audit: LlmRelayAudit[] = [];
  const policy = opts.policy ?? policyFor();
  const client = openRouterKeysClient(MGMT, { apiBase: API, fetch: or.fetch });
  const mk = () => makeLlmRelay({ store, policy: () => policy, llmKeysFor: async () => client, record: (r) => audit.push(r), fetch: or.fetch, now });
  let relay = mk();
  const grant = store.createGrant({ label: 'Class credit', provider: 'openrouter', secretRef: 'mgmt', budgetMicros: 10_000_000, perSeatMicros: opts.perSeat ?? 2_000_000, expiresAt: '2027-01-04T14:59:59.000Z', allow: ['llm-key'], runsPerHour: 0, concurrent: 0 });
  const code = store.share(grant.id, 40, null).code;
  const seatOf = (who: string) => { const r = store.redeem(code, `install-${who}-0000`, who); if (!r.ok) throw new Error(r.refusal); return r; };
  const wire: string[] = [];
  const call = async (path: string, token: string, init: { method?: string; body?: unknown; header?: 'bearer' | 'x-api-key' } = {}) => {
    const headers = new Headers({ 'content-type': 'application/json', 'anthropic-version': '2023-06-01', cookie: 'sid=leak' });
    if (init.header === 'x-api-key') headers.set('x-api-key', token); else headers.set('authorization', `Bearer ${token}`);
    const res = await relay.handle(new Request(`${RELAY}${path}`, { method: init.method ?? (init.body ? 'POST' : 'GET'), headers, ...(init.body ? { body: JSON.stringify(init.body) } : {}) }));
    const text = res ? await res.text() : '';
    wire.push(text);
    return { status: res?.status ?? 0, text, type: res?.headers.get('content-type') ?? '' };
  };
  const leaked = () => or.keys.some((k) => [...wire, JSON.stringify(audit)].some((t) => t.includes(k.key))) || [...wire, JSON.stringify(audit)].some((t) => t.includes(MGMT));
  return { store, audit, or, grant, code, policy, client, now, wire, seatOf, call, leaked, relay: () => relay, restart: () => { relay = mk(); }, tick: (ms: number) => { clock += ms; } };
}

describe('GRANT-CLASS-LLM-ALL-TOOLS — tools hold a seat token, the relay holds the seat key', () => {
  test('tool setup: Codex → /llm/openai/v1 (Responses) · Claude → /llm/anthropic (Messages) · the device is given no provider key', () => {
    const spec = policyFor().llmKeys.openrouter!;
    expect(spec.delivery).toBe('relay');
    expect(relayToolSetup(`${RELAY}/`, spec)).toEqual({ openai: `${RELAY}/llm/openai/v1`, anthropic: `${RELAY}/llm/anthropic` });
  });

  test('Codex: POST /v1/responses with the seat token → the provider sees the seat key · the SSE stream passes through · no cookie/token upstream', async () => {
    const w = world();
    const a = w.seatOf('a');
    expect(await w.relay().prepare(w.grant, a.seat)).toEqual({ ok: true });
    expect(w.or.keys).toHaveLength(1);
    const r = await w.call('/llm/openai/v1/responses', a.token, { body: { model: 'openai/gpt-5-mini', input: 'hi', stream: true } });
    expect(r.status).toBe(200);
    expect(r.type).toBe('text/event-stream');
    expect(r.text).toContain('response.completed');
    const up = w.or.inference.at(-1)!;
    expect(up.path).toBe('/api/v1/responses');
    expect(up.auth).toBe(`Bearer ${w.or.keys[0]!.key}`);
    expect(up.auth).not.toContain('egs_');
    expect(w.or.keys).toHaveLength(1); // the key prepared at redeem is reused — no second mint
    expect(w.leaked()).toBe(false);
  });

  test('Claude Code (x-api-key) and Claude Desktop (bearer): /v1/messages relayed · /v1/models answers in Anthropic shape, Claude ids only', async () => {
    const w = world();
    const a = w.seatOf('a');
    const m = await w.call('/llm/anthropic/v1/messages', a.token, { header: 'x-api-key', body: { model: 'anthropic/claude-haiku-4.5', max_tokens: 10, messages: [{ role: 'user', content: 'hi' }] } });
    expect(m.status).toBe(200);
    expect(JSON.parse(m.text)).toMatchObject({ type: 'message' });
    const list = JSON.parse((await w.call('/llm/anthropic/v1/models', a.token)).text);
    expect(list.data.map((x: { id: string }) => x.id)).toEqual(['anthropic/claude-haiku-4.5']);
    expect(list.data[0]).toMatchObject({ type: 'model', display_name: 'Claude Haiku' });
    expect(w.leaked()).toBe(false);
  });

  test('only the declared paths: key management / credits / unknown surfaces are 404 and never reach the provider · a provider key is not a seat token', async () => {
    const w = world();
    const a = w.seatOf('a');
    const before = w.or.inference.length;
    for (const p of ['/llm/openai/v1/keys', '/llm/openai/v1/credits', '/llm/openai/v1/chat/completions', '/llm/gemini/v1beta/models', '/llm/openai/v1/responses/../keys']) {
      expect((await w.call(p, a.token, { body: {} })).status).toBe(404);
    }
    expect(w.or.inference.length).toBe(before);
    expect((await w.call('/llm/openai/v1/responses', MGMT, { body: {} })).status).toBe(401);
    expect(await w.relay().handle(new Request(`${RELAY}/v1/grant/me`))).toBeNull(); // not ours — the grant relay answers it
  });

  test('model allow-list: a model outside the class list is refused before the provider (Anthropic-shaped error for Claude)', async () => {
    const w = world({ policy: policyFor({ relay_surfaces: { ...surfaces, anthropic: { ...surfaces.anthropic, models: ['anthropic/claude-haiku-4.5'] } } }) });
    const a = w.seatOf('a');
    const r = await w.call('/llm/anthropic/v1/messages', a.token, { body: { model: 'anthropic/claude-opus-5', messages: [] } });
    expect(r.status).toBe(403);
    expect(JSON.parse(r.text)).toMatchObject({ type: 'error', error: { type: 'permission_error', code: 'model-not-allowed' } });
    expect(w.or.inference).toHaveLength(0);
  });

  test('session end: revoke the grant (or one seat) → the next call is refused at the relay · the provider is not called', async () => {
    const w = world();
    const a = w.seatOf('a');
    const b = w.seatOf('b');
    expect((await w.call('/llm/openai/v1/responses', a.token, { body: { model: 'm' } })).status).toBe(200);
    w.store.revokeSeat(w.grant.id, b.seat.id);
    expect(JSON.parse((await w.call('/llm/openai/v1/responses', b.token, { body: { model: 'm' } })).text)).toMatchObject({ error: { code: 'seat-revoked' } });
    w.store.revokeGrant(w.grant.id);
    const before = w.or.inference.length;
    const r = await w.call('/llm/openai/v1/responses', a.token, { body: { model: 'm' } });
    expect(r.status).toBe(403);
    expect(JSON.parse(r.text)).toMatchObject({ error: { code: 'grant-revoked', message: 'The class session has ended.' } });
    expect(w.or.inference.length).toBe(before);
    w.tick(24 * 3600_000);
    expect(JSON.parse((await w.call('/llm/openai/v1/responses', a.token, { body: { model: 'm' } })).text).error.code).toBe('grant-revoked');
  });

  test('provider limit refusal is a class message, not provider text', async () => {
    const w = world();
    const a = w.seatOf('limit');
    await w.relay().prepare(w.grant, a.seat);
    w.or.keys[0]!.usage = w.or.keys[0]!.limit;
    const r = await w.call('/llm/openai/v1/responses', a.token, { body: {} });
    expect(JSON.parse(r.text).error.code).toBe('seat-cap-reached');
    expect(r.text).not.toContain('Key limit exceeded');
  });

  test('provider refusal shapes are translated only for class credit failures', async () => {
    const w = world();
    const a = w.seatOf('refusal');
    await w.relay().prepare(w.grant, a.seat);
    for (const [status, message, code] of [[401, 'User not found.', 'seat-revoked'], [403, 'Key limit exceeded https://provider.test/workspaces/keys', 'seat-cap-reached']] as const) {
      w.or.refuse({ status, message });
      const r = await w.call('/llm/openai/v1/responses', a.token, { body: {} });
      expect(JSON.parse(r.text).error.code).toBe(code);
      expect(r.text).not.toContain(message);
      expect(r.text).not.toContain('https://');
    }
    w.or.refuse({ status: 403, message: 'unrelated permission failure' });
    const other = await w.call('/llm/openai/v1/responses', a.token, { body: {} });
    expect(other.text).toContain('unrelated permission failure');
  });

  test('relay restart: the key in memory is gone → a new seat key is minted, the old one switched off, the share carried (no refill)', async () => {
    const w = world();
    const a = w.seatOf('a');
    for (let i = 0; i < 3; i++) await w.call('/llm/openai/v1/responses', a.token, { body: { model: 'm' } });
    w.or.keys[0]!.usage = 0.5; // what the provider says the first key used
    w.restart();
    expect((await w.call('/llm/openai/v1/responses', a.token, { body: { model: 'm' } })).status).toBe(200);
    expect(w.or.keys).toHaveLength(2);
    expect(w.or.keys[0]!.disabled).toBe(true);
    expect(w.or.keys[1]!.limit).toBeCloseTo(1.5, 5); // $2.00 share − $0.50 used
  });

  test('two first calls at once mint one key · an upstream error that echoes the key is masked', async () => {
    const w = world();
    const a = w.seatOf('a');
    const rs = await Promise.all([1, 2, 3].map(() => w.call('/llm/openai/v1/responses', a.token, { body: { model: 'm' } })));
    expect(rs.every((r) => r.status === 200)).toBe(true);
    expect(w.or.keys).toHaveLength(1);
    w.or.echo(true);
    const e = await w.call('/llm/openai/v1/responses', a.token, { body: { model: 'm' } });
    expect(e.status).toBe(500);
    expect(e.text).toContain('[key]');
    expect(w.leaked()).toBe(false);
  });

  test('a key-delivery grant is not relayed (the device already holds its own key) · not-yet-open waits', async () => {
    const w = world({ policy: policyFor({ delivery: 'key' }) });
    const a = w.seatOf('a');
    expect(JSON.parse((await w.call('/llm/openai/v1/responses', a.token, { body: {} })).text).error.code).toBe('not-relayed');
    expect(await w.relay().prepare(w.grant, a.seat)).toEqual({ ok: false, code: 'not-relayed' });
  });

  test('redeem through the grant relay (relay delivery): Codex gets the relay Responses URL ⊕ the seat token in its .env — no provider key on the device · release forgets the key', async () => {
    const w = world();
    const llm = w.relay();
    const grantRelay = makeGrantRelay({ store: w.store, policy: () => w.policy, adapters: {}, keyFor: async () => null, peer: () => 'p', record: () => {}, llmKeysFor: async () => w.client, llm, now: w.now });
    const via = async (url: string, init?: RequestInit) => { const res = await grantRelay.handle(new Request(url, init)); w.wire.push(await res.clone().text()); return res; };
    const dir = mkdtempSync(join(tmpdir(), 'llm-relay-dev-'));
    const deps = { home: dir, platform: 'linux' as const, env: {} };
    const r = await redeemCode(`${RELAY}/g/${w.code}`, { install: 'install-dev-00001', name: 'dev', seatsPath: join(dir, 'seats.json'), fetch: via, onLlm: (s, ctx) => applyClassLlm(s, deps, ctx.grant) });
    expect(r).toMatchObject({ ok: true, llm: { applied: true } });
    expect(w.or.keys).toHaveLength(1); // minted at redeem, kept by the relay
    const config = readFileSync(codexConfigPath(dir, {}), 'utf8');
    expect(config).toContain(`base_url = "${RELAY}/llm/openai/v1"`);
    expect(config).toContain('env_key = "ELANOUS_CLASS_TOKEN"');
    const env = readFileSync(codexEnvPath(dir, {}), 'utf8');
    const seat = readSeats(join(dir, 'seats.json'))[0]!;
    expect(env).toContain(`ELANOUS_CLASS_TOKEN=${seat.token}`);
    expect(env).not.toContain('sk-or-');
    // the token in Codex's .env reaches the provider through the relay surface
    const res = await grantRelay.handle(new Request(`${RELAY}/llm/openai/v1/responses`, { method: 'POST', headers: { authorization: `Bearer ${seat.token}`, 'content-type': 'application/json' }, body: '{"model":"m"}' }));
    expect(res.status).toBe(200);
    expect(w.leaked()).toBe(false);
    // giving the seat back switches its key off at the provider; the next call is refused at the relay
    expect((await releaseSeat(seat, join(dir, 'seats.json'), via)).ok).toBe(true);
    expect(w.or.keys[0]!.disabled).toBe(true);
    expect((await grantRelay.handle(new Request(`${RELAY}/llm/openai/v1/responses`, { method: 'POST', headers: { authorization: `Bearer ${seat.token}` }, body: '{}' }))).status).toBe(403);
  });
});

// CLASS-MODEL-LUNA-TERRA (대표 12-14 «luna, terra 위주로») — Codex desktop (Windows ChatGPT app) ignores config.toml `model` and sends its
// own picker model (default Astra · $8/$40 per M) with max_output_tokens 65536: a $2 seat key was refused up front (402, live 12-14).
// The relay sends every Responses call with the grant's class model and a capped max_output_tokens.
describe('CLASS-MODEL-LUNA-TERRA — the relay sends the class model, whatever the tool picked', () => {
  const pinnedPolicy = () => parseGrantPolicy({
    // 출처: graphs/policies/compute-grant.yaml llm_keys.openrouter-relay (routes of graphs/policies/llm/catalog.yaml)
    llm_keys: { openrouter: { management_secret: 'mgmt', api_base: API, key_name_prefix: 'eln-class', max_per_seat_usd: 5, delivery: 'relay',
      relay_surfaces: { openai: { ...surfaces.openai, pin_model: true, max_output_tokens: 16384 }, anthropic: surfaces.anthropic },
      codex: { provider_id: 'elanous-class', env_key: 'ELANOUS_CLASS_TOKEN', model_route: 'luna-openrouter', model_choices: { luna: 'luna-openrouter', terra: 'terra-openrouter' }, wire_api: 'responses' } } },
  });
  const sent = (w: ReturnType<typeof world>) => JSON.parse(w.or.inference.at(-1)!.body) as { model?: string; max_output_tokens?: number };
  const seatOn = (w: ReturnType<typeof world>, model: string | null, who: string) => {
    const g = w.store.createGrant({ label: 'Class credit', provider: 'openrouter', secretRef: 'mgmt', budgetMicros: 10_000_000, perSeatMicros: 2_000_000, expiresAt: '2027-01-04T14:59:59.000Z', allow: ['llm-key'], runsPerHour: 0, concurrent: 0, model });
    const r = w.store.redeem(w.store.share(g.id, 5, null).code, `install-${who}-0000`, who);
    if (!r.ok) throw new Error(r.refusal);
    return r;
  };

  test('policy: luna is the default, terra a choice, nothing else is offered', () => {
    const spec = pinnedPolicy().llmKeys.openrouter!;
    expect(spec.codex.model).toBe('openai/gpt-6-luna');
    expect(spec.codex.choices).toEqual({ luna: 'openai/gpt-6-luna', terra: 'openai/gpt-6.1-terra' });
    expect(pickClassModel(spec, 'terra')).toBe('openai/gpt-6.1-terra');
    expect(pickClassModel(spec, 'sol')).toBeNull();
    expect(pickClassModel(spec, 'toString')).toBeNull();
    expect(spec.surfaces.openai).toMatchObject({ pinModel: true, maxOutputTokens: 16384 });
    expect(spec.surfaces.anthropic).toMatchObject({ pinModel: false, maxOutputTokens: null });
  });

  test("Codex desktop's own pick (Astra · max 65536) goes out as luna with max_output_tokens 16384 · the audit row names the model", async () => {
    const w = world({ policy: pinnedPolicy() });
    const a = w.seatOf('a');
    const r = await w.call('/llm/openai/v1/responses', a.token, { body: { model: 'gpt-6.3-astra', input: 'hello.ps1 을 만들어줘', max_output_tokens: 65536, stream: true } });
    expect(r.status).toBe(200);
    expect(sent(w)).toMatchObject({ model: 'openai/gpt-6-luna', max_output_tokens: 16384, input: 'hello.ps1 을 만들어줘', stream: true });
    expect(w.audit.at(-1)).toMatchObject({ outcome: 'ok', model: 'openai/gpt-6-luna' });
    expect(w.leaked()).toBe(false);
  });

  test('a provider refusal (402 · out of credit) still records the model the call went out with', async () => {
    const w = world({ policy: pinnedPolicy() });
    const a = w.seatOf('a');
    w.or.refuse({ status: 402, message: 'This request requires more credits' });
    const r = await w.call('/llm/openai/v1/responses', a.token, { body: { model: 'gpt-6.3-astra', input: 'hi', max_output_tokens: 65536 } });
    expect(r.status).toBe(402);
    expect(w.audit.at(-1)).toMatchObject({ outcome: 'error', status: 402, model: 'openai/gpt-6-luna' });
  });

  test('the shipped policy (compute-grant.yaml): key and relay delivery offer luna (default) and terra · the relay pins openai at 16384', () => {
    const shipped = loadGrantPolicy();
    for (const id of ['openrouter', 'openrouter-relay']) {
      const spec = shipped.llmKeys[id]!;
      expect(spec.codex.model).toBe('openai/gpt-6-luna');
      expect(spec.codex.choices).toEqual({ luna: 'openai/gpt-6-luna', terra: 'openai/gpt-6.1-terra' });
    }
    expect(shipped.llmKeys['openrouter-relay']!.surfaces.openai).toMatchObject({ pinModel: true, maxOutputTokens: 16384 });
    expect(shipped.llmKeys['openrouter-relay']!.surfaces.anthropic).toMatchObject({ pinModel: false });
  });

  test('eln grant class path (createClassGrant): --model terra is stored on the grant · a name the policy does not offer writes nothing', () => {
    const spec = loadGrantPolicy().llmKeys.openrouter!;
    const store = new GrantStore(':memory:');
    const base = { label: 'Class credit', provider: 'openrouter', secretRef: 'mgmt', budgetMicros: 2_000_000, perSeatMicros: 1_000_000, expiresAt: '2027-01-04T14:59:59.000Z', validFrom: null, keyPrefix: 'class', workspace: null };
    const t = createClassGrant(store, spec, { ...base, model: 'terra' });
    expect(t).toMatchObject({ ok: true, model: 'openai/gpt-6.1-terra' });
    expect(store.grant((t as { grant: { id: string } }).grant.id)!.model).toBe('openai/gpt-6.1-terra');
    expect(createClassGrant(store, spec, base)).toMatchObject({ ok: true, model: 'openai/gpt-6-luna' });
    const before = store.grants().length;
    expect(createClassGrant(store, spec, { ...base, model: 'sol' })).toEqual({ ok: false, message: '--model must be one of: luna · terra' });
    expect(store.grants().length).toBe(before);
  });

  test('the surface allow-list holds on the pinned path: a model outside it is refused before the provider · an allowed one goes out as the grant model · a grant model outside it is never sent', async () => {
    const listed = () => parseGrantPolicy({
      llm_keys: { openrouter: { management_secret: 'mgmt', api_base: API, key_name_prefix: 'eln-class', max_per_seat_usd: 5, delivery: 'relay',
        relay_surfaces: { openai: { ...surfaces.openai, pin_model: true, max_output_tokens: 16384, models: ['openai/gpt-6-luna', 'gpt-6-luna'] }, anthropic: surfaces.anthropic },
        codex: { provider_id: 'elanous-class', env_key: 'ELANOUS_CLASS_TOKEN', model_route: 'luna-openrouter', model_choices: { luna: 'luna-openrouter', terra: 'terra-openrouter' }, wire_api: 'responses' } } },
    });
    const w = world({ policy: listed() });
    const a = w.seatOf('a');
    const out = await w.call('/llm/openai/v1/responses', a.token, { body: { model: 'gpt-6.3-astra', input: 'hi', max_output_tokens: 65536 } });
    expect(out.status).toBe(403);
    expect(JSON.parse(out.text)).toMatchObject({ error: { code: 'model-not-allowed' } });
    expect(w.or.inference).toHaveLength(0);
    expect((await w.call('/llm/openai/v1/responses', a.token, { body: { model: 'gpt-6-luna', input: 'hi' } })).status).toBe(200);
    expect(sent(w).model).toBe('openai/gpt-6-luna');
    const t = seatOn(w, 'openai/gpt-6.1-terra', 't');
    const before = w.or.inference.length;
    expect((await w.call('/llm/openai/v1/responses', t.token, { body: { model: 'gpt-6-luna', input: 'hi' } })).status).toBe(403);
    expect(w.or.inference.length).toBe(before);
  });

  test('a terra class: terra goes out · no max_output_tokens → the cap · a smaller one is kept', async () => {
    const w = world({ policy: pinnedPolicy() });
    const t = seatOn(w, 'openai/gpt-6.1-terra', 't');
    await w.call('/llm/openai/v1/responses', t.token, { body: { model: 'gpt-6-luna', input: 'hi' } });
    expect(sent(w)).toMatchObject({ model: 'openai/gpt-6.1-terra', max_output_tokens: 16384 });
    await w.call('/llm/openai/v1/responses', t.token, { body: { model: 'gpt-6.1-terra', input: 'hi', max_output_tokens: 2000 } });
    expect(sent(w).max_output_tokens).toBe(2000);
  });

  test('a grant model the policy no longer offers falls back to the default (a removed choice never sticks)', async () => {
    const w = world({ policy: pinnedPolicy() });
    const s = seatOn(w, 'openai/gpt-6.2-sol', 's');
    await w.call('/llm/openai/v1/responses', s.token, { body: { model: 'gpt-6.2-sol', input: 'hi' } });
    expect(sent(w).model).toBe('openai/gpt-6-luna');
  });

  test('redeem of a terra class: Codex config.toml names terra (the CLI honours it · the desktop app is held to it by the relay)', async () => {
    const w = world({ policy: pinnedPolicy() });
    const g = w.store.createGrant({ label: 'Class credit', provider: 'openrouter', secretRef: 'mgmt', budgetMicros: 10_000_000, perSeatMicros: 2_000_000, expiresAt: '2027-01-04T14:59:59.000Z', allow: ['llm-key'], runsPerHour: 0, concurrent: 0, model: 'openai/gpt-6.1-terra' });
    const code = w.store.share(g.id, 5, null).code;
    const grantRelay = makeGrantRelay({ store: w.store, policy: () => w.policy, adapters: {}, keyFor: async () => null, peer: () => 'p', record: () => {}, llmKeysFor: async () => w.client, llm: w.relay(), now: w.now });
    const dir = mkdtempSync(join(tmpdir(), 'llm-relay-terra-'));
    const deps = { home: dir, platform: 'linux' as const, env: {} };
    const r = await redeemCode(`${RELAY}/g/${code}`, { install: 'install-terra-0001', name: 'terra', seatsPath: join(dir, 'seats.json'), fetch: (u, i) => grantRelay.handle(new Request(u, i)), onLlm: (s, ctx) => applyClassLlm(s, deps, ctx.grant) });
    expect(r).toMatchObject({ ok: true, llm: { applied: true } });
    expect(readFileSync(codexConfigPath(dir, {}), 'utf8')).toContain('model = "openai/gpt-6.1-terra"');
    expect(readSeats(join(dir, 'seats.json'))[0]!.llm?.model).toBe('openai/gpt-6.1-terra');
  });

  test('Claude Code (anthropic surface) is not pinned · an unreadable body on the pinned surface is refused before the provider', async () => {
    const w = world({ policy: pinnedPolicy() });
    const a = w.seatOf('a');
    await w.call('/llm/anthropic/v1/messages', a.token, { body: { model: 'anthropic/claude-haiku-4.5', max_tokens: 64, messages: [{ role: 'user', content: 'hi' }] } });
    expect(sent(w)).toMatchObject({ model: 'anthropic/claude-haiku-4.5', max_tokens: 64 });
    const before = w.or.inference.length;
    const res = await w.relay().handle(new Request(`${RELAY}/llm/openai/v1/responses`, { method: 'POST', headers: { authorization: `Bearer ${a.token}`, 'content-type': 'application/json' }, body: 'not json' }));
    expect(res?.status).toBe(403);
    expect(w.or.inference.length).toBe(before);
  });
});

// CLASS-IMAGE-RELAY (0.4.18 P0) — the seat's «image» command: one prompt → one picture through the relay's openai surface image path.
// The relay sends the surface's image model whatever the tool asked (another model id is refused before the provider), one image,
// base64; the seat token never reaches the provider or the logs; the picture is written next to the workspace files.
describe('CLASS-IMAGE-RELAY — one picture per call, the class image model, the seat key stays on the relay', () => {
  const IMG = 'vendor/img-sim';
  // 출처: 내부 문서 `COMPUTE-GRANT` §9i sim fixture — the shipped openai surface plus its image path (model given as is here)
  const imagePolicy = () => parseGrantPolicy({
    llm_keys: { openrouter: { management_secret: 'mgmt', api_base: API, key_name_prefix: 'eln-class', max_per_seat_usd: 5, delivery: 'relay',
      relay_surfaces: { openai: { ...surfaces.openai, pin_model: true, max_output_tokens: 16384, image: { path: 'v1/images', model: IMG } }, anthropic: surfaces.anthropic },
      codex: { provider_id: 'elanous-class', env_key: 'ELANOUS_CLASS_TOKEN', model: 'vendor/text-sim', wire_api: 'responses' } } },
  });

  test('U1: Studio MCP saves the class PNG and rejects requests outside the image route', async () => {
    const packRoot = join(import.meta.dir, '../../ux-sim/worlds');
    const runDir = mkdtempSync(join(tmpdir(), 'class-image-'));
    try {
      const { rows } = await runSimWorldPackInProcess({
        world: 'ops', seed: 1, engine: 'graph', only: 'CLASS-IMAGE-RELAY', runDir, packRoot,
        expectFile: join(packRoot, 'expect/ops/class-image-relay.json'), expectBaseFile: null,
      });
      expect(rows).toEqual([expect.objectContaining({ scenario: 'CLASS-IMAGE-RELAY', verdict: 'pass' })]);
    } finally {
      rmSync(runDir, { recursive: true, force: true });
    }
  }, 30_000);

  test('the shipped policy names a catalog image route on the openai surface', () => {
    const img = loadGrantPolicy().llmKeys['openrouter-relay']?.surfaces.openai?.image;
    expect(img?.path).toBe('v1/images');
    expect(typeof img?.model === 'string' && img.model.length > 0).toBe(true);
  });

  test('C1: a picture request goes out with the image model (n 1 · base64 · no stream) whatever the tool sent · the provider sees the seat key, not the token', async () => {
    const w = world({ policy: imagePolicy() });
    const a = w.seatOf('a');
    for (const asked of [undefined, IMG, 'img-sim']) {
      const out = await w.call('/llm/openai/v1/images', a.token, { body: { ...(asked ? { model: asked } : {}), prompt: 'a booth backdrop', size: '1024x1024', n: 4, stream: true, response_format: 'url', models: ['other'], user: a.token } });
      expect(out.status).toBe(200);
      const sent = JSON.parse(w.or.inference.at(-1)!.body) as Record<string, unknown>;
      expect(sent).toEqual({ model: IMG, n: 1, response_format: 'b64_json', prompt: 'a booth backdrop', aspect_ratio: '1:1' });
      expect(sent.stream).toBeUndefined();
      expect(w.or.inference.at(-1)!.path).toBe('/api/v1/images');
      expect(w.or.inference.at(-1)!.auth.startsWith('Bearer sk-or-v1-SEAT')).toBe(true);
    }
    expect(w.leaked()).toBe(false);
    expect(JSON.stringify(w.audit)).not.toContain(a.token);
  });

  test('C2: another model on the image path is refused before the provider · the image path is only open where the surface declares it', async () => {
    const w = world({ policy: imagePolicy() });
    const a = w.seatOf('a');
    const before = w.or.inference.length;
    const other = await w.call('/llm/openai/v1/images', a.token, { body: { model: 'vendor/pricey-image', prompt: 'x' } });
    expect(other.status).toBe(403);
    expect(JSON.parse(other.text)).toMatchObject({ error: { code: 'model-not-allowed' } });
    expect(w.or.inference.length).toBe(before);
    const plain = world();
    const p = plain.seatOf('p');
    const closed = await plain.call('/llm/openai/v1/images', p.token, { body: { prompt: 'x' } });
    expect(closed.status).toBe(404);
    expect(plain.or.inference).toHaveLength(0);
  });

  test('E1: the session ended → the class refusal text, no provider call', async () => {
    const w = world({ policy: imagePolicy() });
    const a = w.seatOf('a');
    w.store.revokeGrant(w.grant.id);
    const before = w.or.inference.length;
    const out = await w.call('/llm/openai/v1/images', a.token, { body: { prompt: 'x' } });
    expect(out.status).toBeGreaterThanOrEqual(400);
    expect(w.or.inference.length).toBe(before);
  });

  test('U1: runImageOnSeat (the elanous-studio image command seat path) writes the picture next to the workspace files · never over another file · the token only to its relay', async () => {
    const w = world({ policy: imagePolicy() });
    const a = w.seatOf('a');
    const dir = mkdtempSync(join(tmpdir(), 'image-seat-'));
    const seatsPath = join(dir, 'seats.json');
    writeFileSync(seatsPath, JSON.stringify({ seats: [{ relay: RELAY, grant: w.grant.id, seat: a.seat.id, token: a.token, from: 'Class credit', jobs: ['llm-key'], until: '2027-01-04T14:59:59.000Z', redeemedAt: '2027-01-04T01:00:00.000Z',
      llm: { provider: 'openrouter', envKey: 'ELANOUS_CLASS_TOKEN', profile: 'elanous-class', providerId: 'elanous-class', model: 'vendor/text-sim', limit: '$2.00', expiresAt: '2027-01-04T14:59:59.000Z' } }], pending: [] }));
    const sentTo: string[] = [];
    const via = async (url: string, init?: RequestInit) => { sentTo.push(new URL(url).origin); return (await w.relay().handle(new Request(url, init)))!; };
    const work = join(dir, 'work');
    const first = await runImageOnSeat({ seatsPath, prompt: 'a booth backdrop', outDir: work, name: 'backdrop', fetch: via, now: w.now });
    expect(first).toMatchObject({ ok: true, path: join(work, 'backdrop.png'), costUsd: 0.039 });
    expect(readFileSync(join(work, 'backdrop.png')).subarray(1, 4).toString()).toBe('PNG');
    const second = await runImageOnSeat({ seatsPath, prompt: 'a booth backdrop', outDir: work, name: 'backdrop', fetch: via, now: w.now });
    expect(second).toMatchObject({ ok: true, path: join(work, 'backdrop-1.png') });
    expect(new Set(sentTo)).toEqual(new Set([RELAY]));
    expect(await runImageOnSeat({ seatsPath, prompt: '', outDir: work, fetch: via, now: w.now })).toMatchObject({ ok: false, refusal: 'bad-prompt' });
    // review r1: a model seat past its end → seat-ended (not no-credit), and no provider call
    const before = w.or.inference.length;
    expect(await runImageOnSeat({ seatsPath, prompt: 'x', outDir: work, fetch: via, now: () => Date.parse('2027-01-05T00:00:00Z') })).toMatchObject({ ok: false, refusal: 'seat-ended' });
    expect(w.or.inference.length).toBe(before);
    // review r1: a cost the provider did not give (null) stays unknown — never reported as free
    const nullCost = async (url: string, init?: RequestInit) => {
      const res = (await w.relay().handle(new Request(url, init)))!;
      const body = await res.json() as Record<string, any>;
      return Response.json({ ...body, usage: { cost: null } }, { status: res.status });
    };
    const unknown = await runImageOnSeat({ seatsPath, prompt: 'a booth backdrop', outDir: work, name: 'backdrop', fetch: nullCost, now: w.now });
    expect(unknown.ok).toBe(true);
    expect('costUsd' in unknown).toBe(false);
  });
});

describe('CLASS-CODEX-402-MAXTOKENS', () => {
  test('direct delivery accepts only a live issued key on Responses, clamps large or omitted limits, preserves smaller limits', async () => {
    const w = world({ policy: loadGrantPolicy(), perSeat: 100000 });
    const relay = makeGrantRelay({ store: w.store, policy: () => w.policy, adapters: {}, keyFor: async () => null,
      peer: () => 'sim', record: () => {}, llmKeysFor: async () => w.client, llm: w.relay(), now: w.now });
    const res = await relay.handle(new Request(RELAY + '/v1/grant/redeem', { method: 'POST',
      body: JSON.stringify({ code: w.code, install: 'simulation-direct' }) }));
    expect(res.status).toBe(200);
    const path = '/llm/openai/v1/responses';
    const key = w.or.keys[0]!.key;
    const body = { input: 'Hello', stream: true };
    expect((await w.call(path, 'unissued', { body })).status).toBe(401);
    expect((await w.call('/llm/anthropic/v1/messages', key, { body })).status).toBe(401);
    expect(w.or.inference).toHaveLength(0);
    for (const max_output_tokens of [undefined, 65536, 512]) {
      expect((await w.call(path, key, { body: { ...body, max_output_tokens } })).status).toBe(200);
      expect(JSON.parse(w.or.inference.at(-1)!.body)).toMatchObject({ ...body, max_output_tokens: max_output_tokens === 512 ? 512 : 16384 });
    }
    w.store.keyDisabled(w.store.keys(w.grant.id)[0]!.id, 0);
    expect((await w.call(path, key, { body })).status).toBe(401);
    expect(w.or.inference).toHaveLength(3);
    expect(w.or.keys).toHaveLength(1);
  });

  test('only the affected seat sees the warning, and only until its next successful Responses turn', async () => {
    const w = world();
    const a = w.seatOf('one'), b = w.seatOf('two');
    const relay = makeGrantRelay({ store: w.store, policy: () => w.policy, adapters: {}, keyFor: async () => null,
      peer: () => 'sim', record: () => {}, llm: w.relay(), now: w.now });
    const blocked = async (token: string) => {
      const res = await relay.handle(new Request(RELAY + '/v1/grant/me', { headers: { authorization: 'Bearer ' + token } }));
      expect(res.status).toBe(200);
      return (await res.json()).badge.creditBlocked === true;
    };
    const turn = () => w.call('/llm/openai/v1/responses', a.token, { body: { input: 'Hello' } });
    w.or.refuse({ status: 402, message: 'private provider detail' });
    expect((await turn()).status).toBe(402);
    expect(JSON.stringify(w.audit)).not.toContain('private provider detail');
    expect(await blocked(a.token)).toBe(true);
    expect(await blocked(b.token)).toBe(false);
    w.or.refuse(undefined);
    await w.call('/llm/openai/v1/models', a.token);
    expect(await blocked(a.token)).toBe(true);
    expect((await turn()).status).toBe(200);
    expect(await blocked(a.token)).toBe(false);
  });
});

test('desktop/GOAL-DESKTOP-UPDATE-PUSH-HINT-B-PROOF — hello, versions, me and open SSE share one feed', async () => {
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const stream = new ReadableStream<Uint8Array>({ start(c) { controller = c; c.enqueue(new TextEncoder().encode('data: first\n\n')); } });
  const policy = policyFor();
  policy.desktopHint = loadGrantPolicy().desktopHint;
  const w = world({ stream, policy });
  const a = w.seatOf('Student');
  const b = w.seatOf('Second');
  expect(await w.relay().prepare(w.grant, a.seat)).toEqual({ ok: true });
  let calls = 0;
  let down = false;
  let release!: () => void;
  const slow = new Promise<void>(resolve => { release = resolve; });
  const feedFetch = async () => {
    calls++;
    await slow;
    if (down) throw new Error('offline');
    return Response.json({ v: 1, channels: { stable: { version: '0.4.18', win32: { version: '0.4.20' } } } });
  };
  const relay = makeGrantRelay({ store: w.store, policy: () => policy, now: w.now, feedFetch,
    adapters: {}, keyFor: async () => null, peer: () => null, record() {}, llm: w.relay() });
  const hello = '/v1/desktop/hello';
  const header = 'x-elanous-desktop-latest';
  const send = (path = hello, version = '0.4.9', platform = 'win32', token = a.token) =>
    relay.handle(new Request(RELAY + path, {
      headers: { authorization: 'Bearer ' + token, 'x-elanous-desktop': `v=${version}; p=${platform}; u=failed` },
      ...(path.startsWith('/llm/') ? { method: 'POST', body: JSON.stringify({ input: 'hi', stream: true }) } : {}),
    }));
  const config = getUserConfig(join(mkdtempSync(join(tmpdir(), 'grant-hint-')), 'config.json'));
  await runWithUserConfigSnapshot({ ...config, raw: {} }, async () => {
    const changes = () => w.store.db.query<{ n: number }, []>('SELECT total_changes() AS n').get()!.n;
    const before = changes();
    const replies = await Promise.all(Array.from({ length: 80 }, () => send()));
    expect(calls).toBe(1);
    expect(changes() - before).toBe(1);
    expect(replies.every(r => r.status === 200 && !r.headers.has(header))).toBe(true);
    expect(await replies[0]!.json()).toEqual({ latest: null, critical: false });
    const me = await send('/v1/grant/me');
    expect(me.status).toBe(200);
    expect(me.headers.has(header)).toBe(false);
    const sse = await send('/llm/openai/v1/responses');
    expect(sse.status).toBe(200);
    expect(sse.headers.has(header)).toBe(false);
    const first = await sse.body!.getReader().read();
    expect(new TextDecoder().decode(first.value)).toBe('data: first\n\n');
    controller.close();
    expect(calls).toBe(1);
    release();
    await Bun.sleep(0);
    expect(await (await send()).json()).toEqual({ latest: '0.4.20', critical: false });
    expect(w.store.desktopSeen()).toMatchObject([{ name: 'Student', version: '0.4.9', update_outcome: 'failed' }]);
    expect((await send('/v1/grant/me')).headers.get(header)).toBe('0.4.20');
    expect((await send(hello, '0.4.20')).headers.has(header)).toBe(false);
    expect((await send(hello, '0.4.18', 'darwin')).headers.has(header)).toBe(false);
    expect((await send(hello, '0.4.9', 'darwin')).headers.get(header)).toBe('0.4.18');
    expect((await send(hello, '0.4.9', 'darwin', 'unknown')).status).toBe(401);
    w.store.revokeSeat(w.grant.id, b.seat.id);
    expect((await send(hello, '0.4.9', 'darwin', b.token)).status).toBe(403);
    expect(calls).toBe(1);
  });
  const raw = { grant: { desktopUpdate: { criticalMin: '0.4.15' } } };
  await runWithUserConfigSnapshot({ ...config, raw }, async () => {
    w.tick(59_999);
    expect((await send(hello, '0.4.15')).headers.get(header)).toBe('0.4.20');
    expect(w.store.desktopSeen().map(r => r.version)).toEqual(['0.4.9']);
    w.tick(1);
    down = true;
    const res = await send('/v1/grant/me', '0.4.14');
    expect(calls).toBe(2);
    expect(res.headers.get(header)).toBe('0.4.20; critical');
    expect(await (await send()).json()).toEqual({ latest: '0.4.20', critical: true });
    expect(calls).toBe(2);
  });
  down = false;
  const program = new Command();
  let output = '';
  registerGrantVersions(program.command('grant'), () => w.store, line => { output = line; }, feedFetch);
  await program.parseAsync(['grant', 'versions', w.grant.id], { from: 'user' });
  expect(output.split('\n')).toEqual(['1 seats · 0 on latest 0.4.20 · 1 behind', '0.4.14 · 1',
    'Student · win32 · 0.4.14 · failed · ' + new Date(w.now()).toISOString() + ' · behind']);
});

test('desktop hints — malformed first pointer, recovery, JSON counts by platform and cache bounds', async () => {
  const policy = policyFor();
  policy.desktopHint = parseGrantPolicy({ desktop_hint: { pointer_cache_ms: 1 } }).desktopHint;
  expect(policy.desktopHint.pointerCacheMs).toBe(10_000);
  expect(parseGrantPolicy({ desktop_hint: { pointer_cache_ms: 9_000_000 } }).desktopHint.pointerCacheMs).toBe(3_600_000);
  const w = world({ policy });
  let version = 'invalid';
  const feedFetch = async () => Response.json({ v: 1, channels: { stable: { version, darwin: { version: '1.0.0' } } } });
  const relay = makeGrantRelay({ store: w.store, policy: () => policy, now: w.now, feedFetch,
    adapters: {}, keyFor: async () => null, peer: () => null, record() {} });
  const send = (token: string, platform: string) => relay.handle(new Request(RELAY + '/v1/desktop/hello', {
    headers: { authorization: 'Bearer ' + token, 'x-elanous-desktop': `v=1.0.0; p=${platform}; u=none` },
  }));
  const first = await send(w.seatOf('Current').token, 'darwin');
  const behind = w.seatOf('Behind');
  expect(first.headers.has('x-elanous-desktop-latest')).toBe(false);
  expect(await first.json()).toEqual({ latest: null, critical: false });
  await Bun.sleep(0);
  w.tick(10_000);
  version = '1.1.0';
  expect((await send(behind.token, 'win32')).headers.has('x-elanous-desktop-latest')).toBe(false);
  await Bun.sleep(0);
  expect((await send(behind.token, 'win32')).headers.get('x-elanous-desktop-latest')).toBe(version);
  const program = new Command();
  let output = '';
  registerGrantVersions(program.command('grant'), () => w.store, line => { output = line; }, feedFetch);
  await program.parseAsync(['grant', 'versions', '--json'], { from: 'user' });
  expect(JSON.parse(output)).toMatchObject({ counts: { '1.0.0': 2 }, onLatest: 1,
    seats: [{ name: 'Behind', platform: 'win32', version: '1.0.0', update_outcome: 'none', seen_at: new Date(w.now()).toISOString(), status: 'behind' },
      { name: 'Current', platform: 'darwin', version: '1.0.0', update_outcome: 'none', seen_at: new Date(w.now() - 10_000).toISOString(), status: 'latest' }],
    behind: [{ name: 'Behind', platform: 'win32', update_outcome: 'none' }] });
});

test.each(['text', 'json', 'offline text', 'offline json', 'partial text', 'partial json'])('desktop versions — platform-only pointer and every seat in %s', async mode => {
  const w = world();
  const win = w.seatOf('Windows');
  const mac = w.seatOf('Mac');
  let stable: object = { win32: { version: '1.1.0' }, darwin: { version: '1.0.0' } };
  const feedFetch = async () => Response.json({ v: 1, channels: { stable } });
  const relay = makeGrantRelay({ store: w.store, policy: () => w.policy, now: w.now, feedFetch,
    adapters: {}, keyFor: async () => null, peer: () => null, record() {} });
  const hello = (platform: string, token: string, version = '1.0.0') => relay.handle(new Request(RELAY + '/v1/desktop/hello', {
    headers: { authorization: 'Bearer ' + token, 'x-elanous-desktop': `v=${version}; p=${platform}; u=none` },
  }));
  const header = 'x-elanous-desktop-latest';
  await hello('darwin', mac.token);
  await Bun.sleep(0);
  expect((await hello('win32', win.token)).headers.get(header)).toBe('1.1.0');
  expect((await hello('darwin', mac.token, '0.9.0')).headers.get(header)).toBe('1.0.0');
  expect((await hello('darwin', mac.token)).headers.has(header)).toBe(false);
  const program = new Command();
  let output = '';
  const offline = mode.startsWith('offline');
  registerGrantVersions(program.command('grant'), () => w.store, line => { output = line; },
    offline ? async () => { throw new Error('offline'); } : feedFetch);
  const partial = mode.startsWith('partial');
  if (partial) {
    stable = { darwin: { version: '1.2.0' } };
    w.tick(w.policy.desktopHint.pointerCacheMs);
    expect((await hello('win32', win.token)).headers.get(header)).toBe('1.1.0');
    await Bun.sleep(0);
    expect((await hello('win32', win.token)).headers.has(header)).toBe(false);
    expect((await hello('darwin', mac.token)).headers.get(header)).toBe('1.2.0');
  }
  const json = mode.endsWith('json');
  await program.parseAsync(['grant', 'versions', ...(json ? ['--json'] : [])], { from: 'user' });
  const summary = offline ? '2 seats · unknown on latest unknown · unknown behind'
    : partial ? '2 seats · unknown on latest win32 unknown / darwin 1.2.0 · unknown behind'
    : '2 seats · 1 on latest win32 1.1.0 / darwin 1.0.0 · 1 behind';
  const macStatus = offline ? 'unknown' : partial ? 'behind' : 'latest';
  const winStatus = offline || partial ? 'unknown' : 'behind';
  if (json) {
    expect(JSON.parse(output)).toMatchObject({
      summary, onLatest: offline || partial ? null : 1, behind: offline || partial ? null : [{ name: 'Windows' }],
      seats: [{ name: 'Mac', status: macStatus }, { name: 'Windows', status: winStatus }],
    });
  } else {
    expect(output.split('\n')[0]).toBe(summary);
    const timestamp = new Date(w.now()).toISOString();
    expect(output).toContain(`Mac · darwin · 1.0.0 · none · ${timestamp} · ${macStatus}`);
    expect(output).toContain(`Windows · win32 · 1.0.0 · none · ${timestamp} · ${winStatus}`);
  }
});
