// DESKTOP-WIN-CODE-BRAIN-WSL ⊕ GRANT-REDEEM-IDEMPOTENT-DEVICE ⊕ DESKTOP-HUB-KEY-NOT-BRAIN (P0 · 12-10 22:4x–22:5x Windows 11 zero-base):
// a special code (or a key typed in «Connect your AI») must reach the Elanous brain where the daemon runs, so the daemon leaves setup
// mode and the first chat goes · the same code typed again on the same device keeps its one seat. A fake OpenRouter (provisioning ⊕ a
// chat that accepts only live keys), the real relay ⊕ store, a fake vault, the real ai-connect.yaml key rows and the real setup check.
// No shadow mode: these scenes, then the Windows 11 rerun.
import { afterEach, beforeEach, describe, expect, setSystemTime, test } from 'bun:test';
import { mkdtempSync, readFileSync, renameSync, mkdirSync, rmdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Command } from 'commander';
import { registerAiConnectCommand } from '../../cli/ai-connect-cli.js';
import { _resetKeyCacheForTests, getOpenRouterApiKey } from '../../config.js';
import { checkSetupStatus, readNexusSetupMode } from '../../nexus/setup-status.js';
import { hydrateEnvFromVault, liveVaultKeyDeps, nexusBrainBoot } from '../../nexus/boot-vault-keys.js';
import { buildUserConfig, resolveRoleLlm } from '../../user-config.js';
import { liveRoleLlmDeps, roleLlm } from '../../loop-agent/role-llm.js';
import { llmConfigFor } from '../../llm/provider-credentials.js';
import type { UserConfig } from '../../user-config/types.js';
import { decideProviderForConfig, getProviderForConfig, getProviderForConfigAsync } from '../../llm.js';
import { resolveUsableLlm } from '../../llm/usable-llm.js';
import { healBrainRoute, pointBrainAt, type BrainRouteDeps } from '../../onboarding/brain-route.js';
import { detectConnections, keyIdMatches, loadAiConnectPolicy } from '../../onboarding/ai-connect.js';
import { checkReadiness } from '../../cli/doctor-readiness.js';
import { applyClassBrain, brainStatePath, undoClassBrain, type BrainSetupDeps } from './brain-setup.js';
import { adoptOnDevice, redeemOnDevice, releaseClassSeat } from './cli.js';
import { readSeats, redeemCode } from './client.js';
import { openRouterKeysClient } from './llm-keys.js';
import { endOfDay, loadGrantPolicy, parseGrantPolicy, parseMoney, type GrantPolicy } from './policy.js';
import { makeGrantRelay } from './relay.js';
import { makeLlmRelay } from './llm-relay.js';
import { GrantStore } from './store.js';

const MGMT = 'sk-or-v1-MGMTBRAINSIM0123456789abcdefSECRET';
const API = 'https://openrouter.test/api/v1';
const RELAY = 'http://relay.test';
// 출처: graphs/policies/ai-connect.yaml — the OpenRouter key row (key_provider openrouter → key_env); read, not restated
const OR_ENV = loadAiConnectPolicy().providers.find((p) => p.keyProvider === 'openrouter')!.keyEnv;

const policy = parseGrantPolicy({
  relay: { redeem_per_peer_per_min: 100 },
  jobs: {},
  // 출처: graphs/policies/compute-grant.yaml llm_keys.openrouter — the shipped class shape (key delivery · $5 clamp)
  llm_keys: { openrouter: { management_secret: 'openrouter-mgmt-sample', api_base: API, key_name_prefix: 'eln-class', max_per_seat_usd: 5, // 출처: 내부 문서 `COMPUTE-GRANT` §9 — the shipped clamp
    codex: { provider_id: 'elanous-openrouter', profile: 'elanous-class', env_key: 'ELANOUS_OPENROUTER_KEY', model: 'openai/gpt-5-mini', wire_api: 'responses' } } },
  display: { krw_per_usd: 1400, expiry_utc_offset_minutes: 540 },
});

/** A fake OpenRouter: provisioning with the management key · `chat(key)` = what the brain's first call meets. */
function fakeOpenRouter() {
  const keys: Array<{ hash: string; name: string; key: string; limit: number; disabled: boolean }> = [];
  let n = 0;
  const fetch = async (url: string, init: RequestInit): Promise<Response> => {
    if (url.endsWith('/v1/chat/completions') && chat(new Headers(init.headers).get('authorization')?.slice('Bearer '.length)) === 'ok') {
      return new Response('data: {"choices":[{"delta":{"content":"connected"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } });
    }
    if (new Headers(init.headers).get('authorization') !== `Bearer ${MGMT}`) return new Response('{}', { status: 401 });
    const u = new URL(url);
    if (u.pathname === '/api/v1/workspaces') return Response.json({ data: [{ id: 'ws-default', slug: 'default' }] });
    const path = u.pathname.replace('/api/v1/keys', '');
    const body = init.body ? JSON.parse(String(init.body)) : {};
    if (init.method === 'POST' && path === '') {
      const k = { hash: `h${++n}`, name: body.name, key: `sk-or-v1-BRAINSEAT${n}xxxxxxxxxxxxxxxxxxxx${n}`, limit: body.limit, disabled: false };
      keys.push(k);
      return new Response(JSON.stringify({ data: { hash: k.hash, name: k.name, limit: k.limit, usage: 0, disabled: false }, key: k.key }), { status: 201 });
    }
    if (init.method === 'GET' && path === '') return Response.json({ data: keys.map(({ key: _k, ...r }) => ({ ...r, usage: 0 })) });
    const one = keys.find((k) => `/${k.hash}` === path);
    if (!one) return new Response('{}', { status: 404 });
    if (init.method === 'GET') return Response.json({ data: { hash: one.hash, name: one.name, limit: one.limit, usage: 0, disabled: one.disabled } });
    if (init.method === 'PATCH') { if (typeof body.disabled === 'boolean') one.disabled = body.disabled; return Response.json({ data: { hash: one.hash } }); }
    return new Response('?', { status: 405 });
  };
  const chat = (key: string | undefined) => { const k = keys.find((x) => x.key === key); return !k ? 'unknown' : k.disabled ? 'disabled' : 'ok'; };
  return { fetch, keys, chat };
}

function fakeVault() {
  const m = new Map<string, string>();
  return { m, vault: { get: async (id: string) => m.get(id), set: async (id: string, v: string) => { m.set(id, v); }, delete: async (id: string) => m.delete(id) } };
}

// 출처: the fixture's own size — 2 seats is the smallest code where «a second device takes the last seat» and «then it is full» both show
function world(seats = 2, relayDelivery = false) {
  const or = fakeOpenRouter();
  const store = new GrantStore(':memory:', () => new Date(Date.parse('2027-01-04T01:00:00Z')));
  const client = openRouterKeysClient(MGMT, { apiBase: API, fetch: or.fetch });
  const activePolicy: GrantPolicy = relayDelivery ? loadGrantPolicy() : policy;
  const provider = relayDelivery ? 'openrouter-relay' : 'openrouter';
  const now = () => Date.parse('2027-01-04T01:00:00Z');
  const llmRelay = makeLlmRelay({ store, policy: () => activePolicy, llmKeysFor: async () => client, record: () => {}, fetch: or.fetch, now });
  const relay = makeGrantRelay({ store, policy: () => activePolicy, adapters: {}, keyFor: async () => MGMT, peer: () => 'peer', record: () => {}, now, llmKeysFor: async () => client, llm: llmRelay });
  const fetchRelay = async (url: string, init?: RequestInit) => relay.handle(new Request(url, init));
  const grant = store.createGrant({ label: 'Sample class credit', provider, secretRef: 'openrouter-mgmt-sample', budgetMicros: parseMoney('$100', 1400), perSeatMicros: parseMoney('$2', 1400), expiresAt: endOfDay('2027-01-04', 540), allow: ['llm-key'], runsPerHour: 0, concurrent: 0, validFrom: null, keyPrefix: null });
  const code = store.share(grant.id, seats, null).code;
  const dir = mkdtempSync(join(tmpdir(), 'code-brain-sim-'));
  const seatsPath = (side: string) => join(dir, side, 'compute-grant', 'seats.json');
  const brain = (side: string, v = fakeVault()): BrainSetupDeps & { m: Map<string, string> } => ({ m: v.m, vault: v.vault, statePath: brainStatePath(seatsPath(side)), keyIdFor: (p) => loadAiConnectPolicy().providers.find((x) => x.keyProvider === p)?.keyEnv ?? null });
  const seatsTaken = () => store.db.query<{ n: number }, []>('SELECT COUNT(*) n FROM compute_grant_seats WHERE revoked_at IS NULL AND released_at IS NULL').get()!.n;
  return { or, store, relay, fetchRelay, grant, code, dir, seatsPath, brain, seatsTaken };
}

/** The daemon booting after the code: env ⊳ key cache (an empty temp dir here) ⊳ the vault (ai-connect.yaml key rows). */
async function bootDaemon(vault: Map<string, string>, cfgProvider: 'auto' | 'openrouter' | 'openai-codex', vaultGet = async (id: string) => vault.get(id)) {
  const names = (await liveVaultKeyDeps()).names();
  const filled = await hydrateEnvFromVault({ names: () => names, vaultGet }, process.env);
  _resetKeyCacheForTests();
  const cfg = buildUserConfig();
  cfg.llm = { ...cfg.llm, provider: cfgProvider, model: undefined, apiKey: '' };
  const check = () => checkSetupStatus({ cfg, pwaBuilt: true, codexOAuthAvailable: () => false, resolveGrokCredential: (() => null) as never, exists: () => false });
  // the supervisor started it in setup mode (no brain at the first boot) — the flag is still in its environment
  return { filled, cfg, setup: readNexusSetupMode({ ELANOUS_NEXUS_SETUP_MODE: '1' }, check) };
}

const KEEP = ['ELANOUS_GRANT_RELAY_LOCAL', 'ELANOUS_STATE_DIR', 'ELANOUS_LLM_MODE', 'ELANOUS_KEY_CACHE_DIR', 'OPENROUTER_API_KEY', 'XAI_API_KEY', 'GROK_API_KEY', 'ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'GEMINI_API_KEY', 'ZAI_API_KEY', 'OPENGATEWAY_API_KEY', OR_ENV];
let saved: Record<string, string | undefined> = {};
beforeEach(() => {
  saved = Object.fromEntries(KEEP.map((k) => [k, process.env[k]]));
  for (const k of KEEP) delete process.env[k];
  process.env.ELANOUS_STATE_DIR = mkdtempSync(join(tmpdir(), 'code-brain-instance-'));
  process.env.ELANOUS_KEY_CACHE_DIR = mkdtempSync(join(tmpdir(), 'code-brain-cache-')); // no host key cache in these scenes
  _resetKeyCacheForTests();
});
afterEach(() => {
  for (const k of KEEP) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
  _resetKeyCacheForTests();
});

describe('DESKTOP-WIN-CODE-BRAIN-WSL — a code connects the Elanous brain where the daemon runs', () => {
  test('Windows ⊕ WSL: the desktop redeems once → hands seat ⊕ key to WSL → daemon leaves setup mode → first chat answers', async () => {
    const w = world();
    const wsl = w.brain('wsl');
    // the Windows desktop's redeem (Windows device id) — Codex desktop on Windows is written by its own handler (code-benefits.ts)
    let given: Parameters<NonNullable<Parameters<typeof redeemCode>[1]['onLlm']>>[0] | null = null;
    const r = await redeemCode(w.code, { relay: RELAY, install: 'win-desktop-install-0001', name: 'Desktop', seatsPath: w.seatsPath('windows'), fetch: w.fetchRelay,
      onLlm: async (llm) => { given = llm; return { ok: true }; } });
    expect(r.ok).toBe(true);
    const seat = readSeats(w.seatsPath('windows'))[0]!;
    // the bridge: `eln grant adopt --stdin --json` inside WSL — the key only on stdin
    const adopted = await adoptOnDevice(JSON.stringify({ seat, llm: given }), { seatsPath: w.seatsPath('wsl'), brain: wsl });
    expect(adopted.ok).toBe(true);
    expect(adopted.message).not.toContain(given!.key);
    expect(readSeats(w.seatsPath('wsl')).map((s) => s.seat)).toEqual([seat.seat]); // `eln ai` in WSL shows the code ✓ — same seat
    expect(w.seatsTaken()).toBe(1); // one PC, one seat
    expect(wsl.m.get(OR_ENV)).toBe(given!.key);
    // the brain state file names the vault id and a hash — never the key
    expect(readFileSync(brainStatePath(w.seatsPath('wsl')), 'utf8')).not.toContain(given!.key);
    // restart: the daemon boots with the vault key → normal mode → its first call is accepted by the provider
    const boot = await bootDaemon(wsl.m, 'auto');
    expect(boot.filled).toContain(OR_ENV);
    expect(boot.setup).toEqual({ setupMode: false, setupMissing: [] });
    expect(w.or.chat(getOpenRouterApiKey())).toBe('ok');
  });

  test('macOS native: `eln ai code` (redeemOnDevice) connects the brain on the same machine', async () => {
    const w = world();
    const mac = w.brain('mac');
    const lines: string[] = [];
    const r = await redeemOnDevice(w.code, { relay: RELAY, out: (l) => lines.push(l), seatsPath: w.seatsPath('mac'), fetch: w.fetchRelay, claudeCode: false,
      codex: async () => ({ ok: true }), brain: mac });
    expect(r.ok).toBe(true);
    expect((r as { brain?: { ok: boolean } }).brain?.ok).toBe(true);
    expect(lines.join('\n')).toContain(`Elanous brain connected with the code (${OR_ENV})`);
    expect(lines.join('\n')).not.toMatch(/sk-or-v1-BRAINSEAT/);
    const boot = await bootDaemon(mac.m, 'auto');
    expect(boot.setup.setupMode).toBe(false);
    expect(w.or.chat(getOpenRouterApiKey())).toBe('ok');
  });

  test('a key the person saved is kept («already have a key») · undo removes only what the code put there', async () => {
    const own = 'sk-or-v1-PERSONOWNKEYxxxxxxxxxxxxxxxx';
    const v = fakeVault(); v.m.set(OR_ENV, own);
    const w = world();
    const b = w.brain('mac', v);
    const kept = await applyClassBrain({ provider: 'openrouter', key: 'sk-or-v1-CODEKEYxxxxxxxxxxxxxxxxxxxx' }, w.grant.id, b);
    expect(kept).toMatchObject({ ok: true, changed: false });
    expect(kept.detail).toContain('You already have your own');
    expect(v.m.get(OR_ENV)).toBe(own);
    expect((await undoClassBrain(w.grant.id, b)).removed).toBe(false);
    expect(v.m.get(OR_ENV)).toBe(own);
    // without a key of their own: the code's key goes in and comes out again on release
    const v2 = fakeVault();
    const b2 = w.brain('mac2', v2);
    await applyClassBrain({ provider: 'openrouter', key: 'sk-or-v1-CODEKEYxxxxxxxxxxxxxxxxxxxx' }, w.grant.id, b2);
    expect(v2.m.get(OR_ENV)).toBeDefined();
    expect((await undoClassBrain(w.grant.id, b2)).removed).toBe(true);
    expect(v2.m.has(OR_ENV)).toBe(false);
  });

  test('relay-delivery seat connects the brain on adoption', async () => {
    const w = world(2, true);
    const original = globalThis.fetch;
    process.env.ELANOUS_STATE_DIR = join(w.dir, 'wsl');
    process.env.ELANOUS_LLM_MODE = 'real';
    setSystemTime(new Date('2027-01-04T01:00:00Z'));
    try {
      const brain = w.brain('wsl');
      expect((await bootDaemon(brain.m, 'auto')).setup.setupMode).toBe(true);
      let given: Parameters<NonNullable<Parameters<typeof redeemCode>[1]['onLlm']>>[0] | undefined;
      const redeemed = await redeemCode(w.code, { relay: RELAY, install: 'relay-desktop-install-0001', name: 'Desktop', seatsPath: w.seatsPath('desktop'), fetch: w.fetchRelay,
        onLlm: async (llm) => { given = llm; return { ok: true }; } });
      expect(redeemed).toMatchObject({ ok: true });
      const seat = readSeats(w.seatsPath('desktop'))[0]!;
      expect(given).toMatchObject({ via: 'relay' });
      expect(given!.key).toBe(seat.token);
      const adopted = await adoptOnDevice(JSON.stringify({ seat, llm: given }), { seatsPath: w.seatsPath('wsl'), brain });
      expect(adopted.brain?.ok).toBe(true);
      const boot = await bootDaemon(brain.m, 'auto');
      expect(boot.setup).toEqual({ setupMode: false, setupMissing: [] });
      const calls: string[][] = [];
      const models: string[] = [];
      let spent = false;
      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const req = new Request(input, init);
        calls.push([req.url, req.headers.get('authorization') ?? '']);
        models.push((JSON.parse(await req.clone().text()) as { model: string }).model);
        // 출처: llm-relay.ts — 'seat-cap-reached' is 402 with this code
        if (spent) return Response.json({ error: { message: 'Your class credit is used up.', code: 'seat-cap-reached' } }, { status: 402 });
        return w.relay.handle(req);
      }) as typeof fetch;
      const firstRun = await bootDaemon(brain.m, 'openai-codex');
      expect(firstRun.setup.setupMode).toBe(false);
      expect(getProviderForConfig(firstRun.cfg).defaultModel).toBe(given!.model);
      const runtime = await getProviderForConfigAsync(boot.cfg);
      let answer = '';
      for await (const chunk of runtime.chat([{ role: 'user', content: 'hello' }], {})) answer += chunk;
      expect(calls).toEqual([[`${RELAY}/llm/openai/v1/chat/completions`, `Bearer ${seat.token}`]]);
      expect(answer).toBe('connected');
      // The same computer has a brain for a named role too (the goal card asks «planning» and got «no brain»): same relay, class model.
      const role = resolveRoleLlm('planning', { config: boot.cfg });
      expect(role.provider).toBe('openrouter');
      const live = liveRoleLlmDeps();
      const planner = roleLlm('planning', { site: 'test' }, { ...live, resolve: () => role, fallbacks: () => [],
        provider: (name, model) => getProviderForConfig({ ...boot.cfg, llm: llmConfigFor(boot.cfg.llm, name, model) }, model) });
      expect((await planner!.complete('Plan.', 'hello')).text).toBe('connected');
      expect(calls).toHaveLength(2);
      expect(calls[1]).toEqual(calls[0]);
      expect(models).toEqual([given!.model, given!.model]);
      // The class credit is used up: the role stops with the chat. Nothing else is asked — no other provider, no second route.
      spent = true;
      calls.length = 0;
      await expect(roleLlm('planning', { site: 'test' }, { ...live, resolve: () => role })!.complete('Plan.', 'hello')).rejects.toThrow();
      expect(calls.length).toBeGreaterThan(0);
      expect(calls.every(([url, auth]) => url === `${RELAY}/llm/openai/v1/chat/completions` && auth === `Bearer ${seat.token}`)).toBe(true);
      expect(calls).toHaveLength(1);
    } finally {
      globalThis.fetch = original;
      setSystemTime();
    }
  });

  test('a relay-delivered code (seat token) is said in words — the brain is not pointed at it', async () => {
    const w = world();
    const r = await applyClassBrain({ provider: 'openrouter-relay', key: 'egs_seat_token', via: 'relay' }, w.grant.id, w.brain('x'));
    expect(r.ok).toBe(false);
    expect(r.detail).toContain('relay');
  });

  test('release gives the seat back and takes the code key out of the brain', async () => {
    const w = world();
    const mac = w.brain('mac');
    await redeemOnDevice(w.code, { relay: RELAY, out: () => {}, seatsPath: w.seatsPath('mac'), fetch: w.fetchRelay, claudeCode: false, codex: async () => ({ ok: true }), brain: mac });
    expect(mac.m.has(OR_ENV)).toBe(true);
    const rel = await releaseClassSeat({ seatsPath: w.seatsPath('mac'), codexDeps: { home: join(w.dir, 'home'), platform: 'darwin' }, fetch: w.fetchRelay, brain: mac });
    expect(rel.ok).toBe(true);
    expect(mac.m.has(OR_ENV)).toBe(false);
  });
});

describe('GRANT-REDEEM-IDEMPOTENT-DEVICE — the same device keeps its one seat', () => {
  const join_ = (w: ReturnType<typeof world>, side: string, install: string) => redeemCode(w.code, { relay: RELAY, install, name: side, seatsPath: w.seatsPath(side), fetch: w.fetchRelay, onLlm: async () => ({ ok: true }) });

  test('same device, same code again → the same seat (no seat taken) · its earlier key switched off, a fresh one given', async () => {
    const w = world(1); // one seat: before the fix the second try said «Every seat on this code is taken.»
    const a = await join_(w, 'pc', 'install-pc-000001');
    const b = await join_(w, 'pc', 'install-pc-000001');
    expect(a.ok && b.ok).toBe(true);
    expect((a as { seat: string }).seat).toBe((b as { seat: string }).seat);
    expect(w.seatsTaken()).toBe(1);
    expect(readSeats(w.seatsPath('pc'))).toHaveLength(1);
    expect(w.or.keys.map((k) => k.disabled)).toEqual([true, false]);
  });

  test('the desktop redeemed and handed the seat over → `eln ai code` on that side reuses it (no second seat under the CLI id)', async () => {
    const w = world(1);
    let given: { key: string } | null = null;
    expect((await redeemCode(w.code, { relay: RELAY, install: 'desktop-install-0001', name: 'Desktop', seatsPath: w.seatsPath('desktop'), fetch: w.fetchRelay, onLlm: async (llm) => { given = llm; return { ok: true }; } })).ok).toBe(true);
    const seat = readSeats(w.seatsPath('desktop'))[0]!;
    await adoptOnDevice(JSON.stringify({ seat, llm: given }), { seatsPath: w.seatsPath('cli'), brain: w.brain('cli') });
    const lines: string[] = [];
    const again = await redeemOnDevice(w.code, { relay: RELAY, out: (l) => lines.push(l), seatsPath: w.seatsPath('cli'), fetch: w.fetchRelay, claudeCode: false, codex: async () => ({ ok: true }), brain: w.brain('cli') });
    expect(again.ok).toBe(true);
    expect(lines.join('\n')).toContain('already has a seat on this code');
    expect(w.seatsTaken()).toBe(1);
  });

  test('seat file write failure after relay success preserves retry key and retry consumes no duplicate', async () => {
    const w = world(1);
    const path = w.seatsPath('pc');
    const keys: string[] = [];
    let failWrite = true;
    const fetch = async (url: string, init?: RequestInit) => {
      if (url.endsWith('/redeem')) keys.push(JSON.parse(String(init?.body)).redeemKey);
      const response = await w.fetchRelay(url, init);
      if (url.endsWith('/redeem') && failWrite) {
        renameSync(path, `${path}.saved`);
        mkdirSync(path); // force the final atomic rename to fail, after the relay has allocated the seat
      }
      return response;
    };
    const join = () => redeemCode(w.code, { relay: RELAY, install: 'install-pc-000001', name: 'pc', seatsPath: path, fetch, onLlm: async () => ({ ok: true }) });
    const first = await join();
    expect(first.ok).toBe(false);
    expect((first as { code: string }).code).toBe('seat-file');
    rmdirSync(path);
    renameSync(`${path}.saved`, path);
    failWrite = false;
    const pending = JSON.parse(readFileSync(path, 'utf8')).pending;
    expect(pending[0].key).toBe(keys[0]);
    const retry = await join();
    expect(retry.ok).toBe(true);
    expect(keys[1]).toBe(keys[0]);
    expect(w.seatsTaken()).toBe(1);
    expect(readSeats(path)).toHaveLength(1);
  });

  test('a new client process retries a persisted key after the relay response is lost', async () => {
    const w = world(1);
    const keys: string[] = [];
    const server = Bun.serve({ port: 0, hostname: '127.0.0.1', async fetch(req) {
      if (new URL(req.url).pathname.endsWith('/redeem')) {
        keys.push((await req.clone().json() as { redeemKey: string }).redeemKey);
      }
      return w.relay.handle(req);
    } });
    const relay = `http://127.0.0.1:${server.port}`;
    const script = `
      import { redeemCode } from ${JSON.stringify(new URL('./client.ts', import.meta.url).href)};
      const [code, relay, seatsPath, drop] = process.argv.slice(1);
      const transport = async (url, init) => {
        const response = await fetch(url, init);
        if (drop === 'yes' && url.endsWith('/redeem')) throw new Error('response lost');
        return response;
      };
      const result = await redeemCode(code, { relay, seatsPath, install: 'install-pc-000001', name: 'pc', fetch: transport, onLlm: async () => ({ ok: true }) });
      console.log(JSON.stringify({ pid: process.pid, result }));
    `;
    const run = async (drop: boolean) => {
      const proc = Bun.spawn([process.execPath, '-e', script, w.code, relay, w.seatsPath('restart'), drop ? 'yes' : 'no'], { stdout: 'pipe', stderr: 'pipe' });
      const [out, err, exit] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
      if (exit !== 0) throw new Error(`client process ${exit}: ${err}`);
      return JSON.parse(out) as { pid: number; result: { ok: boolean; seat?: string } };
    };
    try {
      const first = await run(true);
      expect(first.result.ok).toBe(false);
      expect(w.seatsTaken()).toBe(1);
      const pending = JSON.parse(readFileSync(w.seatsPath('restart'), 'utf8')).pending;
      expect(pending[0].key).toBe(keys[0]);
      const second = await run(false);
      expect(second.pid).not.toBe(first.pid);
      expect(second.result.ok).toBe(true);
      expect(keys).toHaveLength(2);
      expect(keys[1]).toBe(keys[0]);
      expect(w.seatsTaken()).toBe(1);
      expect(readSeats(w.seatsPath('restart'))).toHaveLength(1);
    } finally {
      server.stop(true);
    }
  });

  test('simultaneous same-device requests reuse one key and consume only one seat', async () => {
    const w = world(1);
    const keys: string[] = [];
    let arrive!: () => void;
    const barrier = new Promise<void>((resolve) => { arrive = resolve; });
    const fetch = async (url: string, init?: RequestInit) => {
      if (url.endsWith('/redeem')) {
        keys.push(JSON.parse(String(init?.body)).redeemKey);
        if (keys.length === 2) arrive();
        await barrier;
      }
      return w.fetchRelay(url, init);
    };
    const join = () => redeemCode(w.code, { relay: RELAY, install: 'install-pc-000001', name: 'pc', seatsPath: w.seatsPath('pc'), fetch, onLlm: async () => ({ ok: true }) });
    const [a, b] = await Promise.all([join(), join()]);
    expect(keys).toHaveLength(2);
    expect(keys[0]).toBe(keys[1]);
    expect(w.seatsTaken()).toBe(1);
    expect(readSeats(w.seatsPath('pc'))).toHaveLength(1);
    expect(a.ok || b.ok).toBe(true);
    for (const result of [a, b]) if (!result.ok) expect(result.code).toBe('busy');
    const retry = await join();
    expect(retry.ok).toBe(true);
    expect(keys[2]).toBe(keys[0]);
    const first = a.ok ? a : b;
    if (first.ok && retry.ok) expect(first.seat).toBe(retry.seat);
    expect(w.seatsTaken()).toBe(1);
  });

  test('another device takes a new seat · none left → plain words', async () => {
    const w = world(2);
    expect((await join_(w, 'pc1', 'install-pc1-00001')).ok).toBe(true);
    expect((await join_(w, 'pc2', 'install-pc2-00001')).ok).toBe(true);
    expect(w.seatsTaken()).toBe(2);
    const full = await join_(w, 'pc3', 'install-pc3-00001');
    expect(full.ok).toBe(false);
    expect((full as { message: string }).message).toBe('Every seat on this code is taken.');
    expect(w.seatsTaken()).toBe(2);
  });
});

describe('DESKTOP-HUB-KEY-NOT-BRAIN — a key from «Connect your AI» is the brain', () => {
  test('eln ai key vault write failure → restart has no key and remains in setup', async () => {
    const vault = new Map<string, string>();
    const lines: string[] = [];
    let writes = 0;
    let wired = false;
    const cli = new Command();
    registerAiConnectCommand(cli, { out: (s) => lines.push(s), key: () => ({
      promptSecret: async () => 'sk-or-v1-synthetic-failure',
      validate: async () => true,
      vaultIds: async () => [...vault.keys()],
      storeKey: async () => { writes++; throw new Error('vault unavailable'); },
      wireTool: async () => { wired = true; return null; },
      print: (s) => lines.push(s),
    }) });
    await expect(cli.parseAsync(['node', 'eln', 'ai', 'key'])).rejects.toThrow('could not save the key in the vault');
    expect(writes).toBe(1);
    expect(wired).toBe(false);
    expect(vault.size).toBe(0);
    expect(lines.join('\n')).not.toContain('sk-or-v1-synthetic-failure');
    expect(lines.join('\n')).not.toContain('connected — saved in the vault');
    const boot = await bootDaemon(vault, 'openrouter');
    expect(boot.filled).toEqual([]);
    expect(boot.setup).toEqual({ setupMode: true, setupMissing: ['LLM provider'] });
  });

  test('eln ai key empty input → no validation or save → restart remains in setup', async () => {
    const vault = new Map<string, string>();
    const lines: string[] = [];
    let exit = 0;
    let validates = 0;
    let writes = 0;
    const cli = new Command();
    registerAiConnectCommand(cli, { out: (s) => lines.push(s), setExitCode: (code) => { exit = code; }, key: () => ({
      promptSecret: async () => '   ',
      validate: async () => { validates++; return true; },
      vaultIds: async () => [...vault.keys()],
      storeKey: async () => { writes++; },
      print: (s) => lines.push(s),
    }) });
    await cli.parseAsync(['node', 'eln', 'ai', 'key']);
    expect(exit).toBe(1);
    expect(lines).toContain('no key pasted');
    expect(validates).toBe(0);
    expect(writes).toBe(0);
    const boot = await bootDaemon(vault, 'openrouter');
    expect(boot.filled).toEqual([]);
    expect(boot.setup).toEqual({ setupMode: true, setupMissing: ['LLM provider'] });
  });

  test('`eln ai key` stores it in the vault → boot loads it → provider openrouter (no config key) leaves setup mode → first chat', async () => {
    const or = fakeOpenRouter();
    // a key the provider knows (made through provisioning), typed by the person into the hub
    const made = await (await or.fetch(`${API}/keys`, { method: 'POST', headers: { authorization: `Bearer ${MGMT}` }, body: JSON.stringify({ name: 'own', limit: 5 }) })).json() as { key: string };
    const vault = new Map<string, string>();
    const lines: string[] = [];
    const cli = new Command();
    registerAiConnectCommand(cli, {
      out: (s) => lines.push(s),
      detect: () => ({ platform: 'linux', env: {}, home: '/h', exists: () => false, loginState: async () => 'not-installed', vaultIds: async () => [...vault.keys()], totalMemoryGb: () => 16 }),
      key: () => ({ promptSecret: async () => made.key, validate: async () => true, vaultIds: async () => [...vault.keys()],
        storeKey: async (id, value) => { vault.set(id, value); }, wireTool: async () => null, print: (s) => lines.push(s) }),
    });
    await cli.parseAsync(['node', 'eln', 'ai', 'key']);
    expect(vault.get(OR_ENV)).toBe(made.key);
    expect(lines.join('\n')).not.toContain(made.key);
    const boot = await bootDaemon(vault, 'openrouter');
    expect(boot.filled).toContain(OR_ENV);
    expect(boot.setup).toEqual({ setupMode: false, setupMissing: [] });
    expect(await chatOnce(boot.cfg, or)).toContain('hello from the class key');
  });

  test('a provider the runtime decision does not know (glm · env key only) → the setup check answers, never throws', () => {
    process.env.ZAI_API_KEY = 'zai-sample-key';
    const cfg = buildUserConfig();
    cfg.llm = { ...cfg.llm, provider: 'glm' as never, apiKey: '' };
    expect(() => checkSetupStatus({ cfg, pwaBuilt: true, codexOAuthAvailable: () => false, exists: () => false })).not.toThrow();
  });

  test('a config model routed to another provider does not count as this key (provider openrouter · grok model · no OpenRouter key)', () => {
    const cfg = buildUserConfig();
    cfg.llm = { ...cfg.llm, provider: 'openrouter', apiKey: '', model: 'grok-4.6' };
    const r = checkSetupStatus({ cfg, pwaBuilt: true, codexOAuthAvailable: () => false, exists: () => false,
      decideProviderForConfig: () => ({ provider: 'grok', model: 'grok-4.6', auth: 'oauth' }) as never });
    expect(r.required.find((i) => i.id === 'llm')!.passed).toBe(false);
  });

  test('a vault that cannot be read at boot → nothing filled, the boot goes on (setup mode says what is missing)', async () => {
    const boot = await bootDaemon(new Map([[OR_ENV, 'sk-or-v1-unreadable']]), 'openrouter', async () => { throw new Error('vault locked'); });
    expect(boot.filled).toEqual([]);
    expect(process.env[OR_ENV]).toBeUndefined();
    expect(boot.setup).toEqual({ setupMode: true, setupMissing: ['LLM provider'] });
  });

  test('no key anywhere → still setup mode with «LLM provider» (the check is not loosened)', async () => {
    const boot = await bootDaemon(new Map(), 'openrouter');
    expect(boot.filled).toEqual([]);
    expect(boot.setup.setupMode).toBe(true);
    expect(boot.setup.setupMissing).toContain('LLM provider');
  });
});

/** A config file in memory ⊕ the runtime's own selector; «no Codex login on this PC» = the Codex route answers none (today's box). */
function configWorld(start: Partial<UserConfig['llm']>, roleLlm?: UserConfig['roleLlm']) {
  let cfg = buildUserConfig();
  cfg = { ...cfg, llm: { ...cfg.llm, ...start } as UserConfig['llm'], ...(roleLlm ? { roleLlm } : {}) };
  const saves: UserConfig[] = [];
  const deps: BrainRouteDeps = {
    config: () => cfg,
    usable: (config) => resolveUsableLlm({ config, decide: (c) => (String(c.llm.provider) === 'openai-codex' ? { provider: 'openai-codex', model: 'gpt-x', auth: 'none' } : decideProviderForConfig(c)) }),
    save: (next) => { cfg = next; saves.push(next); },
  };
  return { deps, saves, cfg: () => cfg };
}

describe('DESKTOP-CODE-BRAIN-PROVIDER — the configured provider with no route yields the brain to the key it was given', () => {
  test('replay 12-11 01:4x Windows: llm.provider=openai-codex · no Codex config · OpenRouter key in the vault → boot heals → setupMode false → one chat answers', async () => {
    const or = fakeOpenRouter();
    const made = await (await or.fetch(`${API}/keys`, { method: 'POST', headers: { authorization: `Bearer ${MGMT}` }, body: JSON.stringify({ name: 'class', limit: 2 }) })).json() as { key: string };
    const w = configWorld({ provider: 'openai-codex', model: 'gpt-5.5-codex', apiKey: '' }, { chat: { provider: 'openai-codex', model: 'gpt-5.5-codex' } } as never);
    // boot: vault → env, then the route
    const names = (await liveVaultKeyDeps()).names();
    await hydrateEnvFromVault({ names: () => names, vaultGet: async (id) => (id === OR_ENV ? made.key : undefined) }, process.env);
    _resetKeyCacheForTests();
    const healed = healBrainRoute(loadAiConnectPolicy().providers, process.env, w.deps);
    expect(healed).toMatchObject({ changed: true, provider: 'openrouter' });
    expect(w.cfg().llm.provider).toBe('openrouter');
    expect((w.cfg().llm as { model?: string }).model).toBeUndefined(); // the Codex model is not carried to OpenRouter
    expect(JSON.stringify(w.cfg().roleLlm ?? {})).not.toContain('openai-codex'); // role pins to the dead route dropped
    expect(JSON.stringify(w.saves)).not.toContain(made.key); // the key stays in the vault/env, never in the config
    // the daemon's setup check on the healed config
    const setup = readNexusSetupMode({ ELANOUS_NEXUS_SETUP_MODE: '1' }, () => checkSetupStatus({ cfg: w.cfg(), pwaBuilt: true, codexOAuthAvailable: () => false, exists: () => false }));
    expect(setup).toEqual({ setupMode: false, setupMissing: [] });
    // one real chat call through the runtime provider for that config → the fake OpenRouter answers it with the vault key
    const seen: string[] = [];
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
      seen.push(String(url));
      const auth = new Headers(init?.headers).get('authorization')?.replace(/^Bearer /, '');
      if (or.chat(auth) !== 'ok') return new Response('{"error":{"message":"bad key"}}', { status: 401 });
      const body = JSON.parse(String(init?.body ?? '{}')) as { stream?: boolean };
      if (!body.stream) return Response.json({ id: 'c1', model: 'm', choices: [{ index: 0, message: { role: 'assistant', content: 'hello from the class key' }, finish_reason: 'stop' }], usage: { prompt_tokens: 3, completion_tokens: 4, total_tokens: 7 } });
      const sse = [
        { id: 'c1', model: 'm', choices: [{ index: 0, delta: { role: 'assistant', content: 'hello from the class key' }, finish_reason: null }] },
        { id: 'c1', model: 'm', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 3, completion_tokens: 4, total_tokens: 7 } },
      ].map((c) => `data: ${JSON.stringify(c)}\n\n`).join('') + 'data: [DONE]\n\n';
      return new Response(sse, { status: 200, headers: { 'content-type': 'text/event-stream' } });
    }) as typeof fetch;
    try {
      const provider = getProviderForConfig(w.cfg());
      let reply = '';
      for await (const piece of provider.chat([{ role: 'user', content: 'hi' }], {})) reply += piece;
      expect(reply).toContain('hello from the class key');
      expect(seen.some((u) => u.includes('openrouter.ai'))).toBe(true);
    } finally { globalThis.fetch = realFetch; }
  });

  test('a provider the person chose that works is never overridden (Codex signed in)', () => {
    const w = configWorld({ provider: 'openai-codex', apiKey: '' });
    w.deps.usable = () => ({ usable: true, provider: 'openai-codex', via: 'login', why: 'ok' });
    const r = pointBrainAt('openrouter', w.deps);
    expect(r.changed).toBe(false);
    expect(w.saves).toHaveLength(0);
    expect(healBrainRoute(loadAiConnectPolicy().providers, { [OR_ENV]: 'sk-or-v1-x' }, w.deps)).toBeNull();
  });

  test('a code applied on a PC whose configured provider has no route → llm.provider set by the code (pointBrain on applyClassBrain)', async () => {
    const w = world();
    const cw = configWorld({ provider: 'openai-codex', apiKey: '' });
    const b = { ...w.brain('wsl'), pointBrain: async (p: string) => pointBrainAt(p, cw.deps).detail };
    const r = await applyClassBrain({ provider: 'openrouter', key: 'sk-or-v1-CODEKEYxxxxxxxxxxxxxxxxxxxx' }, w.grant.id, b);
    expect(r.ok).toBe(true);
    expect(r.detail).toContain('Elanous brain now uses openrouter');
    expect(cw.cfg().llm.provider).toBe('openrouter');
  });

  test('no key anywhere → nothing healed (setup mode keeps saying what is missing)', () => {
    const w = configWorld({ provider: 'openai-codex', apiKey: '' });
    expect(healBrainRoute(loadAiConnectPolicy().providers, {}, w.deps)).toBeNull();
    expect(w.saves).toHaveLength(0);
  });

  test('empty vault on restart preserves the provider and stays in setup', async () => {
    const w = configWorld({ provider: 'openai-codex', apiKey: '' });
    const original = structuredClone(w.cfg());
    const boot = await nexusBrainBoot(process.env, { vault: { names: () => [OR_ENV], vaultGet: async () => undefined }, route: w.deps });
    expect(boot.vault).toEqual([]);
    expect(boot.healed).toBeNull();
    expect(w.cfg()).toEqual(original);
    expect(w.saves).toHaveLength(0);
    const setup = readNexusSetupMode({ ELANOUS_NEXUS_SETUP_MODE: '1' }, () => checkSetupStatus({ cfg: w.cfg(), pwaBuilt: true, codexOAuthAvailable: () => false, exists: () => false }));
    expect(setup.setupMode).toBe(true);
  });

  test('vault read failure on restart preserves config and stays in setup', async () => {
    const w = configWorld({ provider: 'openai-codex', model: 'gpt-5.5-codex', apiKey: '' });
    const original = structuredClone(w.cfg());
    const boot = await nexusBrainBoot(process.env, { vault: { names: () => [OR_ENV], vaultGet: async () => { throw new Error('vault read failed'); } }, route: w.deps });
    expect(boot.vault).toEqual([]);
    expect(boot.healed).toBeNull();
    expect(w.cfg()).toEqual(original);
    expect(w.saves).toHaveLength(0);
    const setup = readNexusSetupMode({ ELANOUS_NEXUS_SETUP_MODE: '1' }, () => checkSetupStatus({ cfg: w.cfg(), pwaBuilt: true, codexOAuthAvailable: () => false, exists: () => false }));
    expect(setup.setupMode).toBe(true);
  });

  test('config write failure during restart preserves the old config and setup state', async () => {
    const w = configWorld({ provider: 'openai-codex', model: 'gpt-5.5-codex', apiKey: '' });
    const original = structuredClone(w.cfg());
    let attempts = 0;
    w.deps.save = () => { attempts++; throw new Error('config write failed'); };
    const boot = await nexusBrainBoot(process.env, { vault: { names: () => [OR_ENV], vaultGet: async () => 'sk-or-v1-synthetic-restart' }, route: w.deps });
    expect(boot.vault).toContain(OR_ENV);
    expect(attempts).toBe(1);
    expect(boot.healed).toBeNull();
    expect(w.cfg()).toEqual(original);
    const setup = readNexusSetupMode({ ELANOUS_NEXUS_SETUP_MODE: '1' }, () => checkSetupStatus({ cfg: w.cfg(), pwaBuilt: true, codexOAuthAvailable: () => false, exists: () => false }));
    expect(setup.setupMode).toBe(true);
  });
});

/** A chat through the runtime provider for `cfg`, answered by the fake OpenRouter only for a live key. */
async function chatOnce(cfg: UserConfig, or: ReturnType<typeof fakeOpenRouter>): Promise<string> {
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (_url: string | URL | Request, init?: RequestInit) => {
    const auth = new Headers(init?.headers).get('authorization')?.replace(/^Bearer /, '');
    if (or.chat(auth) !== 'ok') return new Response('{"error":{"message":"bad key"}}', { status: 401 });
    const sse = [{ id: 'c', model: 'm', choices: [{ index: 0, delta: { role: 'assistant', content: 'hello from the class key' }, finish_reason: null }] },
      { id: 'c', model: 'm', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } }]
      .map((c) => `data: ${JSON.stringify(c)}\n\n`).join('') + 'data: [DONE]\n\n';
    return new Response(sse, { status: 200, headers: { 'content-type': 'text/event-stream' } });
  }) as typeof fetch;
  try { let out = ''; for await (const piece of getProviderForConfig(cfg).chat([{ role: 'user', content: 'hi' }], {})) out += piece; return out; }
  finally { globalThis.fetch = realFetch; }
}

describe('DESKTOP-CODE-BRAIN-PROVIDER — one judgment: the list says ✓ ⇔ the brain can use it', () => {
  test('a new PC: `eln ai code <code>` (provider openai-codex · no Codex login) → `eln setup` provider-decision ok → setupMode false → one chat', async () => {
    const w = world();
    const vault = fakeVault();
    const cw = configWorld({ provider: 'openai-codex', model: 'gpt-5.5-codex', apiKey: '' });
    const brain = { ...w.brain('pc', vault), pointBrain: async (p: string) => pointBrainAt(p, cw.deps).detail };
    // 1) `eln ai code <code>` (redeemOnDevice): seat ⊕ Codex ⊕ vault key ⊕ brain route
    const lines: string[] = [];
    const r = await redeemOnDevice(w.code, { relay: RELAY, out: (l) => lines.push(l), seatsPath: w.seatsPath('pc'), fetch: w.fetchRelay, claudeCode: false, codex: async () => ({ ok: true }), brain });
    expect(r.ok).toBe(true);
    expect(cw.cfg().llm.provider).toBe('openrouter');
    expect(lines.join('\n')).toContain('Elanous brain now uses openrouter');
    // 2) `eln setup --non-interactive` in a fresh process: the same load (vault → env) the daemon does, then provider-decision
    const names = (await liveVaultKeyDeps()).names();
    await hydrateEnvFromVault({ names: () => names, vaultGet: async (id) => vault.m.get(id) }, process.env);
    _resetKeyCacheForTests();
    const decision = checkReadiness({ provider: String(cw.cfg().llm.provider), usableLlm: resolveUsableLlm({ config: cw.cfg() }) }).items.find((i) => i.id === 'provider-decision')!;
    expect(decision.status).toBe('ok');
    expect(decision.evidence).toContain('openrouter');
    // 3) the daemon after its restart: setup check on that config → normal mode
    const setup = readNexusSetupMode({ ELANOUS_NEXUS_SETUP_MODE: '1' }, () => checkSetupStatus({ cfg: cw.cfg(), pwaBuilt: true, codexOAuthAvailable: () => false, exists: () => false }));
    expect(setup).toEqual({ setupMode: false, setupMissing: [] });
    // 4) one chat with the key the code gave
    expect(await chatOnce(cw.cfg(), w.or)).toContain('hello from the class key');
  });

  test('the same code typed again on a PC that already holds it (today\'s box) → the brain route still follows the key', async () => {
    const w = world();
    const vault = fakeVault();
    await redeemOnDevice(w.code, { relay: RELAY, out: () => {}, seatsPath: w.seatsPath('pc'), fetch: w.fetchRelay, claudeCode: false, codex: async () => ({ ok: true }), brain: w.brain('pc', vault) });
    // later the config was reset to openai-codex (first-run default) with the key still in the vault
    const cw = configWorld({ provider: 'openai-codex', apiKey: '' });
    const lines: string[] = [];
    const again = await redeemOnDevice(w.code, { relay: RELAY, out: (l) => lines.push(l), seatsPath: w.seatsPath('pc'), fetch: w.fetchRelay, claudeCode: false, codex: async () => ({ ok: true }),
      brain: { ...w.brain('pc', vault), pointBrain: async (p: string) => pointBrainAt(p, cw.deps).detail } });
    expect(again.ok).toBe(true);
    expect(lines.join('\n')).toContain('already has a seat');
    expect(cw.cfg().llm.provider).toBe('openrouter');
    expect(w.seatsTaken()).toBe(1);
  });

  test('a relay seat is never a ✓ row (no false ✓) · a key-delivery seat is', async () => {
    const base = { platform: 'linux' as const, env: {}, home: '/h', exists: () => false, loginState: async () => 'not-installed' as const, vaultIds: async () => [] as string[], totalMemoryGb: () => 16 };
    const relay = await detectConnections({ ...base, codeSeats: () => [{ from: 'Class', until: '2099-01-01T00:00:00Z', via: 'relay' }] });
    expect(relay.connected).toEqual([]);
    expect(relay.code.connected).toBe(false);
    expect(relay.plan.continueTo).toBe('no-ai');
    expect(JSON.stringify(relay.providers)).toContain('not Elanous AI yet');
    const key = await detectConnections({ ...base, vaultIds: async () => [OR_ENV], codeSeats: () => [{ from: 'Class', until: '2099-01-01T00:00:00Z', via: 'key' }] });
    expect(key.code.connected).toBe(true);
    expect(key.connected).toContain('openrouter');
  });

  test('a key saved as a second account (`<KEY_ENV>_2`) — ✓ in the list ⇒ loaded for the brain too', async () => {
    const env: NodeJS.ProcessEnv = {};
    const filled = await hydrateEnvFromVault({ names: () => [OR_ENV], vaultIds: async () => [`${OR_ENV}_2`], matches: keyIdMatches, vaultGet: async (id) => (id === `${OR_ENV}_2` ? 'sk-or-v1-second' : undefined) }, env);
    expect(filled).toEqual([OR_ENV]);
    expect(env[OR_ENV]).toBe('sk-or-v1-second');
  });
});

describe('DESKTOP-CODE-BRAIN-PROVIDER — review #45172 edges', () => {
  test('heal skips a first key row whose provider is not usable and takes the next usable one (policy order)', () => {
    const w = configWorld({ provider: 'openai-codex', apiKey: '' });
    const rows = [{ keyEnv: 'FIRST_KEY', keyProvider: 'first' }, { keyEnv: OR_ENV, keyProvider: 'openrouter' }];
    w.deps.usable = (c) => ({ usable: String(c.llm.provider) === 'openrouter', via: 'none', why: '' });
    const r = healBrainRoute(rows, { FIRST_KEY: 'x', [OR_ENV]: 'sk-or-v1-y' }, w.deps);
    expect(r).toMatchObject({ changed: true, provider: 'openrouter' });
  });

  test('already this provider but no route: a model of another provider is cleared · a fitting model and the role pins stay', () => {
    const w = configWorld({ provider: 'openrouter', model: 'gpt-5.5-codex', apiKey: '' }, { chat: { provider: 'openrouter', model: 'openrouter/x/y' } } as never);
    w.deps.usable = () => ({ usable: false, via: 'none', why: '' });
    w.deps.modelFits = (_p, m) => m.startsWith('openrouter/');
    expect(pointBrainAt('openrouter', w.deps)).toMatchObject({ changed: true });
    expect((w.cfg().llm as { model?: string }).model).toBeUndefined();
    expect(JSON.stringify(w.cfg().roleLlm)).toContain('openrouter/x/y');
    const k = configWorld({ provider: 'openrouter', model: 'openrouter/x/y', apiKey: '' });
    k.deps.usable = () => ({ usable: false, via: 'none', why: '' });
    k.deps.modelFits = (_p, m) => m.startsWith('openrouter/');
    expect(pointBrainAt('openrouter', k.deps).changed).toBe(false);
    expect(k.saves).toHaveLength(0);
  });

  test('vault: the exact id empty, a second account holds the key → that one is loaded (what the list showed ✓)', async () => {
    const env: NodeJS.ProcessEnv = {};
    const filled = await hydrateEnvFromVault({ names: () => [OR_ENV], vaultIds: async () => [OR_ENV, `${OR_ENV}_2`], matches: keyIdMatches,
      vaultGet: async (id) => (id === `${OR_ENV}_2` ? 'sk-or-v1-second' : '') }, env);
    expect(filled).toEqual([OR_ENV]);
    expect(env[OR_ENV]).toBe('sk-or-v1-second');
  });

  test('a relay-only code row says «tools only» too (never read as an Elanous AI connection)', async () => {
    const r = await detectConnections({ platform: 'linux', env: {}, home: '/h', exists: () => false, loginState: async () => 'not-installed', vaultIds: async () => [], totalMemoryGb: () => 16,
      codeSeats: () => [{ from: 'Class', until: '2099-01-01T00:00:00Z', via: 'relay' }] });
    expect(r.code.connected).toBe(false);
    expect(r.code.sources[0]!.where).toContain('not Elanous AI yet');
  });
});

describe('DESKTOP-CODE-BRAIN-PROVIDER — a config key of the same provider is the person\'s', () => {
  test('a new vault key never deletes a working config llm.apiKey of that provider (no data loss)', () => {
    const k = configWorld({ provider: 'openrouter', apiKey: 'sk-or-v1-PERSONCONFIGKEY' });
    k.deps.usable = () => ({ usable: true, provider: 'openrouter', via: 'key', why: '' });
    expect(pointBrainAt('openrouter', k.deps, { newKey: true }).changed).toBe(false);
    expect((k.cfg().llm as { apiKey?: string }).apiKey).toBe('sk-or-v1-PERSONCONFIGKEY');
  });

  test('same provider · a new key · a model of another provider (no route) → the model is cleared, the config key kept', () => {
    const w = configWorld({ provider: 'openrouter', model: 'gpt-5.5-codex', apiKey: '' });
    w.deps.usable = (c) => ({ usable: !(c.llm as { model?: string }).model, via: 'key', why: '' });
    w.deps.modelFits = (_p, m) => m.startsWith('openrouter/');
    expect(pointBrainAt('openrouter', w.deps, { newKey: true })).toMatchObject({ changed: true });
    expect((w.cfg().llm as { model?: string }).model).toBeUndefined();
    expect(w.deps.usable(w.cfg()).usable).toBe(true);
  });
});
