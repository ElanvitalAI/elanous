// CLASS CODE sim (COMPUTE-GRANT §9 · 대표 12-08 17:3x) — a fake OpenRouter (provisioning API ⊕ a chat call that enforces each key's
// limit · expiry · disabled flag), the sharer's relay, students redeeming a code into Codex desktop, and the keys never landing
// in the ledger, the audit, the seat file or any error. No shadow mode: these scenes, then the live rehearsal.
import { describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { classToolsSeat, endClassSession, releaseClassSeat, undoClaudeCodeOnDevice } from './cli.js';
import { resetCodexClassSession } from '../../onboarding/session-reset.js';
import { inspectClassSession } from '../../onboarding/class-session-inspection.js';
import { buildOnboardingReport } from '../../cli/doctor-onboarding.js';
import { applyClaudeCode, claudeSettingsPath } from './tool-connect.js';
import { readSeats, redeemCode, releaseSeat, seatBadge } from './client.js';
import { applyClassLlm, codexConfigPath, codexEnvPath, codexConfigWithClass, codexConfigWithoutClass, undoClassLlm, type CodexSetupDeps } from './codex-setup.js';
import { LlmKeyError, issueSeatKey, mintSheet, openRouterKeysClient, syncGrantKeys, withdrawKeys, writeSecretFile } from './llm-keys.js';
import { endOfDay, localTime, parseGrantPolicy, parseMoney, usdKrw } from './policy.js';
import { makeGrantRelay, type GrantAuditRow } from './relay.js';
import { GrantStore } from './store.js';

const MGMT = 'sk-or-v1-MGMTSIMKEY0123456789abcdefSECRET';
const API = 'https://openrouter.test/api/v1';
const RELAY = 'http://relay.test';

const policy = parseGrantPolicy({
  relay: { redeem_per_peer_per_min: 100 },
  jobs: {},
  // 출처: 내부 문서 `COMPUTE-GRANT` §9 — the fixture copies the shipped policy clamp (max_per_seat_usd)
  llm_keys: { openrouter: { management_secret: 'openrouter-mgmt-sample', api_base: API, key_name_prefix: 'eln-class', max_per_seat_usd: 5,
    codex: { provider_id: 'elanous-openrouter', profile: 'elanous-class', env_key: 'OPENROUTER_API_KEY', model: 'openai/gpt-5-mini', wire_api: 'responses' } } },
  display: { krw_per_usd: 1400, expiry_utc_offset_minutes: 540 },
});

/** A fake OpenRouter: provisioning (create/list/get/patch) with the management key · a «chat» call that spends on a key. */
function fakeOpenRouter(now: () => number) {
  type K = { hash: string; name: string; key: string; limit: number; usage: number; disabled: boolean; expires_at: string };
  const keys: K[] = [];
  const seenAuth: string[] = [];
  const creates: string[] = [];
  let failNextCreate: 'none' | 'lost' | 'refused' | 'echo' = 'none';
  let n = 0;
  const fetch = async (url: string, init: RequestInit): Promise<Response> => {
    const auth = new Headers(init.headers).get('authorization') ?? '';
    seenAuth.push(auth);
    if (auth !== `Bearer ${MGMT}`) return new Response(JSON.stringify({ error: { message: 'bad mgmt key' } }), { status: 401 });
    const u = new URL(url);
    if (u.pathname === '/api/v1/workspaces') return Response.json({ data: [{ id: 'ws-default', slug: 'default' }, { id: 'ws-class', slug: 'sample-class-ws' }] });
    const path = u.pathname.replace('/api/v1/keys', '');
    const body = init.body ? JSON.parse(String(init.body)) : {};
    if (init.method === 'POST' && path === '') creates.push(String(body.workspace_id ?? ''));
    if (init.method === 'POST' && path === '') {
      if (failNextCreate === 'refused') { failNextCreate = 'none'; return new Response(JSON.stringify({ error: { message: 'limit too high' } }), { status: 400 }); }
      if (failNextCreate === 'echo') { failNextCreate = 'none'; return new Response(`upstream echoed ${auth}`, { status: 502 }); }
      const k: K = { hash: `h${++n}`, name: body.name, key: `sk-or-v1-SEAT${n}xxxxxxxxxxxxxxxxxxxxxxxx${n}`, limit: body.limit, usage: 0, disabled: false, expires_at: body.expires_at };
      keys.push(k);
      if (failNextCreate === 'lost') { failNextCreate = 'none'; throw new Error('socket hang up'); }
      return new Response(JSON.stringify({ data: { hash: k.hash, name: k.name, limit: k.limit, usage: 0, disabled: false }, key: k.key }), { status: 201 });
    }
    if (init.method === 'GET' && path === '') {
      const off = Number(u.searchParams.get('offset') ?? 0);
      return Response.json({ data: keys.slice(off, off + 100).map(({ key: _k, ...rest }) => rest) });
    }
    const one = keys.find((k) => `/${k.hash}` === path);
    if (!one) return new Response(JSON.stringify({ error: { message: 'not found' } }), { status: 404 });
    if (init.method === 'GET') { const { key: _k, ...rest } = one; return Response.json({ data: rest }); }
    if (init.method === 'PATCH') { if (typeof body.disabled === 'boolean') one.disabled = body.disabled; return Response.json({ data: { hash: one.hash } }); }
    return new Response('?', { status: 405 });
  };
  /** what Codex would do with the key: spend $ on one call — refused when the provider would refuse it */
  const chat = (key: string, usd: number): 'ok' | 'disabled' | 'expired' | 'limit' | 'unknown' => {
    const k = keys.find((x) => x.key === key);
    if (!k) return 'unknown';
    if (k.disabled) return 'disabled';
    if (Date.parse(k.expires_at) <= now()) return 'expired';
    if (k.usage + usd > k.limit) return 'limit';
    k.usage += usd;
    return 'ok';
  };
  return { fetch, keys, chat, seenAuth, creates, fail: (m: 'lost' | 'refused' | 'echo') => { failNextCreate = m; } };
}

function world(opts: { budget?: number; perSeat?: number; validFrom?: string; keyPrefix?: string } = {}) {
  let clock = Date.parse('2027-01-04T01:00:00Z'); // 10:00 KST, class day
  const now = () => clock;
  const or = fakeOpenRouter(now);
  const store = new GrantStore(':memory:', () => new Date(now()));
  const audit: GrantAuditRow[] = [];
  const client = openRouterKeysClient(MGMT, { apiBase: API, fetch: or.fetch });
  const relay = makeGrantRelay({ store, policy: () => policy, adapters: {}, keyFor: async () => MGMT, peer: (r) => r.headers.get('x-peer'), record: (r) => audit.push(r), now, llmKeysFor: async () => client });
  const responses: string[] = [];
  const fetchVia = (peer: string) => async (url: string, init?: RequestInit) => {
    const headers = new Headers(init?.headers); headers.set('x-peer', peer);
    const res = await relay.handle(new Request(url, { ...init, headers }));
    responses.push(await res.clone().text());
    return res;
  };
  const grant = store.createGrant({ label: 'Sample class credit', provider: 'openrouter', secretRef: 'openrouter-mgmt-sample', budgetMicros: opts.budget ?? parseMoney('100000krw', 1400), perSeatMicros: opts.perSeat ?? parseMoney('₩2,800', 1400), expiresAt: endOfDay('2027-01-04', 540), allow: ['llm-key'], runsPerHour: 0, concurrent: 0, validFrom: opts.validFrom ?? null, keyPrefix: opts.keyPrefix ?? null });
  const code = store.share(grant.id, 60, null).code;
  const dir = mkdtempSync(join(tmpdir(), 'class-code-sim-'));
  const deps = (who: string): CodexSetupDeps => ({ home: join(dir, who, 'home'), platform: 'darwin' });
  const seatsPath = (who: string) => join(dir, who, 'compute-grant', 'seats.json');
  const join_ = (who: string, c = code) => redeemCode(`${RELAY}/g/${c}`, { install: `install-${who}-0000`, name: who, seatsPath: seatsPath(who), fetch: fetchVia(who), onLlm: (llm) => applyClassLlm(llm, deps(who)) });
  /** what Codex would load at start: OPENROUTER_API_KEY from ~/.codex/.env */
  const keyOf = (who: string) => { const p = codexEnvPath(deps(who).home); if (!existsSync(p)) return ''; return /^OPENROUTER_API_KEY=(.+)$/m.exec(readFileSync(p, 'utf8'))?.[1] ?? ''; };
  /** everything that must never hold a key: ledger rows · audit · seat files · Codex config files */
  const leakSurfaces = (who: string[]) => [
    JSON.stringify(store.db.query('SELECT * FROM compute_grant_keys').all()), JSON.stringify(store.db.query('SELECT * FROM compute_grant_seats').all()),
    JSON.stringify(audit), ...who.map((w) => (existsSync(seatsPath(w)) ? readFileSync(seatsPath(w), 'utf8') : '')),
    ...who.map((w) => (existsSync(codexConfigPath(deps(w).home)) ? readFileSync(codexConfigPath(deps(w).home), 'utf8') : '')),
  ].join('\n');
  return { store, relay, audit, responses, or, client, grant, code, join: join_, keyOf, deps, seatsPath, leakSurfaces, tick: (ms: number) => { clock += ms; } };
}

for (const platform of ['win32', 'linux'] as const) {
  test(`${platform}: redeem and use then partial reset releases the seat and doctor sees tracked state clear`, async () => {
    const w = world();
    const deps = { ...w.deps('kim'), platform, protect: () => {} };
    const result = await redeemCode(`${RELAY}/g/${w.code}`, {
      install: 'install-kim-0000', name: 'kim', seatsPath: w.seatsPath('kim'),
      fetch: (url, init) => w.relay.handle(new Request(url, init)),
      onLlm: (llm, ctx) => applyClassLlm(llm, deps, ctx.grant),
    });
    expect(result.ok).toBe(true);
    expect(w.or.chat(w.keyOf('kim'), 0.05)).toBe('ok');
    expect(readSeats(w.seatsPath('kim'))).toHaveLength(1);
    const doctor = () => buildOnboardingReport({
      platform, home: deps.home, env: platform === 'linux' ? { WSL_DISTRO_NAME: 'fixture' } : {},
      exists: existsSync, run: () => null,
      classSession: () => inspectClassSession(deps, join(deps.home, 'instance-seats.json'), [w.seatsPath('kim')]),
    }, { tools: [], pathDirs: [] }).env.find(row => row.id === 'class-session');
    expect(doctor()).toMatchObject({ status: 'human', value: 'Tracked class seat or managed class key remains on this side.' });
    expect(await resetCodexClassSession(deps, { out: () => {}, confirm: async () => true }, {
      seatsPath: join(deps.home, 'instance-seats.json'), additionalSeatsPaths: [w.seatsPath('kim')], fetch: (url, init) => w.relay.handle(new Request(url, init)),
    })).toBe('partial');
    expect(w.keyOf('kim')).toBe('');
    expect(readSeats(w.seatsPath('kim'))).toHaveLength(0);
    expect(doctor()).toMatchObject({ status: 'ok', value: 'No tracked class seats or managed class keys on this side; other session data was not checked.' });
  });
}

describe('CLASS CODE — one official same-day key per seat (COMPUTE-GRANT §9)', () => {
  test('money: ₩ amounts convert at the policy rate · YYYY-MM-DD ends 23:59:59 KST', () => {
    expect(parseMoney('100000krw', 1400)).toBe(71_428_571);
    expect(parseMoney('₩100,000', 1400)).toBe(71_428_571);
    expect(parseMoney('$2', 1400)).toBe(2_000_000);
    expect(usdKrw(2_000_000, 1400)).toBe('$2.00 (≈ ₩2,800)');
    expect(endOfDay('2027-01-04', 540)).toBe('2027-01-04T14:59:59.000Z');
  });

  test('CLASS-CODE-REDEEM-CODEX: code → seat → one limited key → Codex config ⊕ env set · key nowhere else', async () => {
    const w = world();
    const r = await w.join('kim');
    expect(r.ok).toBe(true);
    const ok = r as Extract<typeof r, { ok: true }>;
    expect(ok.llm?.applied).toBe(true);
    // the provider made exactly one key, limited to the seat's share, ending with the class day
    expect(w.or.keys).toHaveLength(1);
    expect(w.or.keys[0]!.limit).toBe(2);
    expect(w.or.keys[0]!.expires_at).toBe('2027-01-04T14:59:59.000Z');
    expect(w.or.keys[0]!.name).toMatch(/^eln-class-/);
    // the student's Codex desktop: class provider ⊕ model as the defaults on top (no `profile =` — Codex ≥ 0.17x refuses it) ·
    // provider section · the key only in <CODEX_HOME>/.env
    const cfg = readFileSync(codexConfigPath(w.deps('kim').home), 'utf8');
    expect(cfg.split('\n').slice(0, 2)).toEqual(['model_provider = "elanous-openrouter" # elanous class code', 'model = "openai/gpt-5-mini" # elanous class code']);
    expect(cfg).not.toMatch(/^profile\s*=/m);
    expect(cfg).toContain('[model_providers.elanous-openrouter]');
    expect(cfg).toContain('base_url = "https://openrouter.test/api/v1"');
    expect(cfg).toContain('env_key = "OPENROUTER_API_KEY"');
    expect(cfg).toContain('wire_api = "responses"');
    expect(cfg).toContain('model = "openai/gpt-5-mini"');
    expect(w.keyOf('kim')).toBe(w.or.keys[0]!.key);
    expect(statSync(codexEnvPath(w.deps('kim').home)).mode & 0o777).toBe(0o600);
    expect(w.or.chat(w.keyOf('kim'), 0.05)).toBe('ok');
    // key nowhere but the env: not in ledger, audit, seat file, Codex config · the ledger keeps its sha256 only
    const leaks = w.leakSurfaces(['kim']);
    expect(leaks).not.toContain(w.keyOf('kim'));
    expect(leaks).not.toContain(MGMT);
    expect(w.store.keys(w.grant.id)[0]!.key_sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(statSync(w.seatsPath('kim')).mode & 0o777).toBe(0o600);
    expect(readSeats(w.seatsPath('kim'))[0]!.llm?.profile).toBe('elanous-class');
    // badge: left = the key's limit minus what the provider says it used
    const b = await seatBadge(readSeats(w.seatsPath('kim'))[0]!, (u, i) => w.relay.handle(new Request(u, i)));
    expect(b.ok && b.badge.left).toBe('$1.95');
  });

  test('limit used up → the provider refuses · budget for N seats → seat N+1 refused before any key is made', async () => {
    const w = world({ budget: 4_000_000, perSeat: 2_000_000 });
    await w.join('a');
    expect(w.or.chat(w.keyOf('a'), 1.5)).toBe('ok');
    expect(w.or.chat(w.keyOf('a'), 0.6)).toBe('limit');
    await w.join('b');
    const c = await w.join('c');
    expect(c.ok).toBe(false);
    expect((c as { code: string }).code).toBe('budget-exhausted');
    expect(w.or.keys).toHaveLength(2);
    expect(w.store.seats(w.grant.id)).toHaveLength(2); // the refused seat was given back
  });

  test('the day ends → calls refused by the provider · the sweep disables the key and records its real use', async () => {
    const w = world();
    await w.join('kim');
    expect(w.or.chat(w.keyOf('kim'), 0.3)).toBe('ok');
    w.tick(14 * 3600_000); // 00:00 KST next day
    expect(w.or.chat(w.keyOf('kim'), 0.01)).toBe('expired');
    const s = await syncGrantKeys(w.store, w.client, w.grant.id, Date.parse('2027-01-04T15:00:01Z'));
    expect(s).toEqual({ live: 0, disabled: 1, unresolved: 0 });
    expect(w.or.keys[0]!.disabled).toBe(true);
    expect(w.store.keys(w.grant.id)[0]!.final_usage_micros).toBe(300_000);
    // and nothing new can be redeemed after the day
    const late = await w.join('late');
    expect(late.ok).toBe(false);
  });

  test('withdraw all at once → every key disabled at the provider · calls refused · new redeem refused', async () => {
    const w = world();
    for (const who of ['a', 'b', 'c']) await w.join(who);
    expect(w.store.revokeGrant(w.grant.id)).toBe(true);
    const r = await withdrawKeys(w.store, w.client, w.grant.id);
    expect(r).toEqual({ disabled: 3, failed: 0 });
    for (const who of ['a', 'b', 'c']) expect(w.or.chat(w.keyOf(who), 0.01)).toBe('disabled');
    expect((await w.join('d')).ok).toBe(false);
    // what is committed after withdraw = what was really used (0 here) — the budget frees up
    expect(w.store.committed(w.grant.id)).toBe(0);
  });

  test('one seat withdrawn → only that key off', async () => {
    const w = world();
    await w.join('a'); await w.join('b');
    const seatA = w.store.seats(w.grant.id).find((s) => s.name === 'a')!;
    w.store.revokeSeat(w.grant.id, seatA.id);
    await withdrawKeys(w.store, w.client, w.grant.id, seatA.id);
    expect(w.or.chat(w.keyOf('a'), 0.01)).toBe('disabled');
    expect(w.or.chat(w.keyOf('b'), 0.01)).toBe('ok');
  });

  test('a mint whose answer was lost → found by name and disabled · the seat is given back · no untracked live key', async () => {
    const w = world();
    w.or.fail('lost');
    const r = await w.join('kim');
    expect(r.ok).toBe(false);
    expect(w.or.keys).toHaveLength(1);
    expect(w.or.keys[0]!.disabled).toBe(true);
    expect(w.store.seats(w.grant.id)).toHaveLength(0);
    // the same device tries again → a fresh key (the retry key was kept)
    const again = await w.join('kim');
    expect(again.ok).toBe(true);
    expect(w.or.keys.filter((k) => !k.disabled)).toHaveLength(1);
  });

  test('a provider error that echoes the management key never reaches the student or the audit', async () => {
    const w = world();
    w.or.fail('echo');
    const r = await w.join('kim');
    expect(r.ok).toBe(false);
    expect(JSON.stringify(r)).not.toContain(MGMT);
    expect(w.responses.join('\n')).not.toContain(MGMT);
    expect(JSON.stringify(w.audit)).not.toContain(MGMT);
    expect(JSON.stringify(w.audit)).toContain('[key]');
  });

  test('Terra #44400: a key made again for the same seat does not refill it — the new key carries only what is left · a spent seat is refused', async () => {
    const w = world();
    const spec = policy.llmKeys.openrouter!;
    const seat = w.store.sheetSeat(w.grant.id, 'refill');
    const first = await issueSeatKey(w.store, w.client, spec, w.store.grant(w.grant.id)!, seat);
    expect(first.ok).toBe(true);
    expect(w.or.chat((first as { issued: { key: string } }).issued.key, 1.5)).toBe('ok'); // $1.50 of the $2.00 share used
    const second = await issueSeatKey(w.store, w.client, spec, w.store.grant(w.grant.id)!, seat);
    expect(second.ok).toBe(true);
    expect(w.or.keys[0]!.disabled).toBe(true);
    expect(w.or.keys[1]!.limit).toBeCloseTo(0.5, 6);
    expect(w.or.chat((second as { issued: { key: string } }).issued.key, 0.5)).toBe('ok');
    const third = await issueSeatKey(w.store, w.client, spec, w.store.grant(w.grant.id)!, seat);
    expect(!third.ok && third.refusal).toBe('seat-cap-reached');
  });

  test('Terra #44400 r2: a key payload under any kind but provider-credential is never written — every caller (redeemCode itself) · seat back', async () => {
    const w = world();
    const calls: string[] = [];
    // the relay's answer rewritten to name another kind while still carrying a key
    const fetchOther = async (u: string | URL | Request, i?: RequestInit) => {
      const res = await w.relay.handle(new Request(u, i));
      if (!String(u).endsWith('/v1/grant/redeem')) return res;
      const body = await res.json() as Record<string, any>;
      return Response.json({ ...body, benefit: { ...body.benefit, kind: 'workspace-join' } }, { status: res.status });
    };
    const r = await redeemCode(`${RELAY}/g/${w.code}`, { install: 'install-kim-0000', name: 'kim', seatsPath: w.seatsPath('kim'), fetch: fetchOther, onLlm: async () => { calls.push('onLlm'); return { ok: true }; } });
    expect(r.ok).toBe(false);
    expect(!r.ok && r.code).toBe('unsupported-benefit');
    expect(calls).toEqual([]);
    expect(readSeats(w.seatsPath('kim'))).toEqual([]);
    expect(w.or.keys.every((k) => k.disabled)).toBe(true); // given back → its key switched off
  });

  test('Terra #44400 r3: `eln grant redeem` path (redeemCode) — an unknown kind without a key, or a provider credential without its settings: refused · seat back', async () => {
    for (const [kind, dropLlm, code] of [['workspace-join', true, 'unsupported-benefit'], ['provider-credential', true, 'missing-payload']] as const) {
      const w = world();
      const rewritten = async (u: string | URL | Request, i?: RequestInit) => {
        const res = await w.relay.handle(new Request(u, i));
        if (!String(u).endsWith('/v1/grant/redeem')) return res;
        const body = await res.json() as Record<string, any>;
        const { llm: _l, ...rest } = body;
        return Response.json({ ...(dropLlm ? rest : body), benefit: { ...body.benefit, kind } }, { status: res.status });
      };
      const r = await redeemCode(`${RELAY}/g/${w.code}`, { install: 'install-kim-0000', name: 'kim', seatsPath: w.seatsPath('kim'), fetch: rewritten, onLlm: async () => ({ ok: true }) });
      expect(!r.ok && r.code).toBe(code);
      expect(readSeats(w.seatsPath('kim'))).toEqual([]);
      expect(w.store.seats(w.grant.id).filter((s) => !s.revoked_at && !(s as { released_at?: string | null }).released_at)).toHaveLength(0);
    }
  });

  test('Terra #44400 r2: a sync that adopts a key while it is still being made — that key is never handed out as a success', async () => {
    const w = world();
    const spec = policy.llmKeys.openrouter!;
    const seat = w.store.sheetSeat(w.grant.id, 'race');
    const racing = { ...w.client, create: async (k: { name: string; limitUsd: number; expiresAt: string }) => {
      const made = await w.client.create(k);
      await syncGrantKeys(w.store, w.client, w.grant.id, Date.parse('2027-01-04T01:00:00Z')); // runs before the answer is read
      return made;
    } };
    const r = await issueSeatKey(w.store, racing, spec, w.store.grant(w.grant.id)!, seat);
    expect(r.ok).toBe(false); // the sync took it for a lost mint and switched it off
    if (r.ok) expect(w.or.chat(r.issued.key, 0.01)).toBe("ok"); // a success is always a working key
    else expect(w.or.keys.every((k) => k.disabled)).toBe(true);
  });

  test('Terra #44400 r3: the sync adopted the key mid-mint but its switch-off has not landed — still never handed out', async () => {
    const w = world();
    const spec = policy.llmKeys.openrouter!;
    const seat = w.store.sheetSeat(w.grant.id, 'race2');
    const slowOff = { ...w.client, disable: async () => { throw new Error('provider busy'); } };
    const racing = { ...w.client, create: async (k: { name: string; limitUsd: number; expiresAt: string }) => {
      const made = await w.client.create(k);
      await syncGrantKeys(w.store, slowOff, w.grant.id, Date.parse('2027-01-04T01:00:00Z')); // adopts · its disable fails
      return made;
    } };
    const r = await issueSeatKey(w.store, racing, spec, w.store.grant(w.grant.id)!, seat);
    expect(r.ok).toBe(false);
    expect(w.or.keys.every((k) => k.disabled)).toBe(true); // the issue path switched it off itself
  });

  test('train review ②: the device setup fails → not «Accepted» — refused, the seat handed back, its key switched off', async () => {
    const w = world();
    const r = await redeemCode(`${RELAY}/g/${w.code}`, { install: 'install-kim-0000', name: 'kim', seatsPath: w.seatsPath('kim'), fetch: (u, i) => w.relay.handle(new Request(u, i)), onLlm: async () => ({ ok: false, detail: 'disk full' }) });
    expect(r.ok).toBe(false);
    expect(!r.ok && r.code).toBe('setup-failed');
    expect(readSeats(w.seatsPath('kim'))).toEqual([]);
    expect(w.or.keys.every((k) => k.disabled)).toBe(true);
    const again = await w.join('kim'); if (!again.ok) console.log('AGAIN', JSON.stringify(again));
    expect(again.ok).toBe(true); // trying again works
  });

  test('train review ③: a mint past its grace still unseen counts in full — the seat is not given a second full key', async () => {
    const w = world();
    const spec = policy.llmKeys.openrouter!;
    const seat = w.store.sheetSeat(w.grant.id, 'lost');
    const lossy = { ...w.client, create: async () => { throw new LlmKeyError('socket hang up', false); }, list: async () => [] };
    expect((await issueSeatKey(w.store, lossy, spec, w.store.grant(w.grant.id)!, seat)).ok).toBe(false);
    w.tick(spec.pendingMintGraceMs + 1_000);
    const r = await issueSeatKey(w.store, w.client, spec, w.store.grant(w.grant.id)!, seat, { now: () => Date.parse('2027-01-04T01:00:00Z') + spec.pendingMintGraceMs + 1_000 });
    expect(r.ok).toBe(false); // the unseen mint may still work: the whole share is taken
  });

  test('train review edge: a lost mint adopted while the provider would not switch it off — the next sync tries again', async () => {
    const w = world();
    const spec = policy.llmKeys.openrouter!;
    const seat = w.store.sheetSeat(w.grant.id, 'lost2');
    const realCreate = w.client.create;
    w.client.create = async (k) => { await realCreate(k); throw new LlmKeyError('socket hang up', false); };
    const noOff = { ...w.client, disable: async () => { throw new Error('provider busy'); } };
    expect((await issueSeatKey(w.store, noOff, spec, w.store.grant(w.grant.id)!, seat)).ok).toBe(false); // adopted, not off
    w.client.create = realCreate;
    expect(w.or.keys[0]!.disabled).toBe(false);
    await syncGrantKeys(w.store, w.client, w.grant.id, Date.parse('2027-01-04T01:05:00Z'));
    expect(w.or.keys[0]!.disabled).toBe(true);
  });

  test('Codex setup lost on the device → redeem again → old key disabled, a new one set (one live key per seat)', async () => {
    const w = world();
    const first = await redeemCode(`${RELAY}/g/${w.code}`, { install: 'install-kim-0000', name: 'kim', seatsPath: w.seatsPath('kim'), fetch: (u, i) => w.relay.handle(new Request(u, i)), onLlm: async () => ({ ok: false, detail: 'disk full' }) });
    expect(first.ok && first.llm?.applied).toBe(false);
    const second = await w.join('kim');
    expect(second.ok && second.llm?.applied).toBe(true);
    expect(w.or.keys).toHaveLength(2);
    expect(w.or.keys[0]!.disabled).toBe(true);
    expect(w.or.chat(w.keyOf('kim'), 0.01)).toBe('ok');
    expect(w.store.seats(w.grant.id)).toHaveLength(1);
  });

  test('undo: Codex config back byte for byte (an earlier profile restored) · env variable removed', async () => {
    const w = world();
    const home = w.deps('kim').home;
    const original = 'model = "gpt-5"\nprofile = "work"\n\n[profiles.work]\nmodel = "o3"\n\n[mcp_servers.x]\ncommand = "x"\n';
    const { mkdirSync } = await import('node:fs');
    mkdirSync(join(home, '.codex'), { recursive: true });
    writeFileSync(codexConfigPath(home), original);
    writeFileSync(codexEnvPath(home), 'OTHER=1\n');
    await w.join('kim');
    const cfg = readFileSync(codexConfigPath(home), 'utf8');
    expect(cfg).toContain('# eln-class-prev # profile = "work"');
    expect(cfg).toContain('# eln-class-prev # model = "gpt-5"');
    expect(readFileSync(`${codexConfigPath(home)}.eln-class-backup`, 'utf8')).toBe(original);
    // running setup twice keeps one section
    const { codex } = policy.llmKeys.openrouter!;
    const twice = codexConfigWithClass(cfg, { providerId: codex.providerId, profile: codex.profile, apiBase: API, envKey: codex.envKey, wireApi: codex.wireApi, model: codex.model });
    expect(twice.split('[model_providers.elanous-openrouter]')).toHaveLength(2);
    expect(codexConfigWithoutClass(twice)).toBe(original);
    const u = await undoClassLlm('OPENROUTER_API_KEY', w.deps('kim'));
    expect(u).toEqual({ configChanged: true, envCleared: true });
    expect(readFileSync(codexConfigPath(home), 'utf8')).toBe(original);
    expect(w.keyOf('kim')).toBe('');
    expect(readFileSync(codexEnvPath(home), 'utf8')).toBe('OTHER=1\n');
  });

  test('printed sheet path: keys on sheet seats count against the same budget and withdraw the same way', async () => {
    const w = world({ budget: 6_000_000, perSeat: 2_000_000 });
    const spec = policy.llmKeys.openrouter!;
    const made: string[] = [];
    for (let i = 1; i <= 4; i++) {
      const seat = w.store.sheetSeat(w.grant.id, `sheet-${i}`);
      const r = await issueSeatKey(w.store, w.client, spec, w.store.grant(w.grant.id)!, seat);
      if (!r.ok) { w.store.dropFreshSeat(seat.id); expect(r.refusal).toBe('budget-exhausted'); break; }
      made.push(r.issued.key);
    }
    expect(made).toHaveLength(3);
    w.store.revokeGrant(w.grant.id);
    await withdrawKeys(w.store, w.client, w.grant.id);
    for (const k of made) expect(w.or.chat(k, 0.01)).toBe('disabled');
    expect(JSON.stringify(w.store.db.query('SELECT * FROM compute_grant_keys').all())).not.toContain(made[0]!);
  });

  test('the management key goes only to the provisioning API', async () => {
    const w = world();
    await w.join('kim');
    expect(w.or.seenAuth.every((a) => a === `Bearer ${MGMT}`)).toBe(true);
    expect(w.responses.join('\n')).not.toContain(MGMT);
  });

  test('teacher flags: keys named class-001… · valid-from (KST) — redeem waits, sheet keys stay off until the class opens', async () => {
    expect(localTime('2027-01-04T09:00', 540)).toBe('2027-01-04T00:00:00.000Z');
    const w = world({ validFrom: localTime('2027-01-04T11:00', 540), keyPrefix: 'class' }); // clock = 10:00 KST
    const early = await w.join('kim');
    expect(early.ok).toBe(false);
    expect((early as { code: string }).code).toBe('not-yet-open');
    const sheet = await mintSheet(w.store, w.client, policy.llmKeys.openrouter!, w.store.grant(w.grant.id)!, 2, 'sheet', () => Buffer.from('png'));
    expect(sheet.made).toBe(2);
    expect(w.or.keys.map((k) => k.name)).toEqual([`class-001-${w.grant.id.replace(/^grant_/, '')}`, `class-002-${w.grant.id.replace(/^grant_/, '')}`]);
    expect(w.or.keys.every((k) => k.disabled)).toBe(true); // off until 11:00 KST
    const firstKey = sheet.csv.split('\n')[1]!.split(',')[2]!;
    expect(w.or.chat(firstKey, 0.01)).toBe('disabled');
    w.tick(3600_000); // 11:00 KST
    const s = await syncGrantKeys(w.store, w.client, w.grant.id, Date.parse('2027-01-04T02:00:00Z'));
    expect(s.live).toBe(2);
    expect(w.or.chat(firstKey, 0.01)).toBe('ok');
    expect((await w.join('kim')).ok).toBe(true);
    expect(w.or.keys[2]!.name).toBe(`class-003-${w.grant.id.replace(/^grant_/, '')}`);
    // the sheet holds keys (it is the hand-out) — the ledger and audit never do
    expect(sheet.html).toContain(firstKey);
    expect(w.leakSurfaces(['kim'])).not.toContain(firstKey);
  });

  test('«I have a paid ChatGPT account» after redeeming → seat given back · key off · its place on the code free again', async () => {
    const w = world();
    const store2 = w.store;
    const one = store2.share(w.grant.id, 1, null).code;
    expect((await w.join('kim', one)).ok).toBe(true);
    expect((await w.join('lee', one)).ok).toBe(false); // the one seat is taken
    const seat = readSeats(w.seatsPath('kim'))[0]!; // 출처: 내부 문서 `COMPUTE-GRANT` §9i sim fixture
    const r = await releaseSeat(seat, w.seatsPath('kim'), (u, i) => w.relay.handle(new Request(u, i)));
    expect(r.ok).toBe(true);
    expect(readSeats(w.seatsPath('kim'))).toHaveLength(0);
    expect(w.or.chat(w.or.keys[0]!.key, 0.01)).toBe('disabled');
    expect((await w.join('lee', one)).ok).toBe(true);
    expect(w.audit.some((a) => a.event === 'release' && a.outcome === 'ok')).toBe(true);
  });

  test('Terra #44227: a release whose key cannot be switched off is not «released» — the seat stays, stopped and tracked', async () => {
    const w = world();
    await w.join('kim');
    const seat = readSeats(w.seatsPath('kim'))[0]!; // 출처: 내부 문서 `COMPUTE-GRANT` §9i sim fixture
    const realDisable = w.client.disable;
    w.client.disable = async () => { throw new Error('provider down'); };
    const r = await releaseSeat(seat, w.seatsPath('kim'), (u, i) => w.relay.handle(new Request(u, i)));
    expect(r.ok).toBe(false);
    expect(readSeats(w.seatsPath('kim'))).toHaveLength(1);
    expect(w.store.seats(w.grant.id)[0]!.released_at ?? null).toBeNull();
    w.client.disable = realDisable;
    expect((await releaseSeat(seat, w.seatsPath('kim'), (u, i) => w.relay.handle(new Request(u, i)))).ok).toBe(true);
    expect(w.or.chat(w.or.keys[0]!.key, 0.01)).toBe('disabled');
  });

  test('Terra #44227: a withdraw that lands while the provider is minting wins — the new key never goes out', async () => {
    const w = world();
    const spec = policy.llmKeys.openrouter!;
    const seat = w.store.sheetSeat(w.grant.id, 'sheet-1');
    const realCreate = w.client.create;
    w.client.create = async (k) => { const made = await realCreate(k); w.store.revokeGrant(w.grant.id); return made; };
    const r = await issueSeatKey(w.store, w.client, spec, w.store.grant(w.grant.id)!, seat);
    expect(r.ok).toBe(false);
    expect(w.or.keys[0]!.disabled).toBe(true);
    expect(w.store.keys(w.grant.id, { live: true })).toHaveLength(0);
  });

  test('Terra #44227 r3: a lost mint unseen is never given up while it could work — tracked, counted, adopted when it appears; the seat may mint again after the grace', async () => {
    const w = world({ budget: 4_000_000, perSeat: 2_000_000 });
    const spec = policy.llmKeys.openrouter!;
    const seat = w.store.sheetSeat(w.grant.id, 'sheet-1');
    const realCreate = w.client.create;
    let late: (() => Promise<unknown>) | null = null;
    w.client.create = async (k) => { late = () => realCreate(k); throw new Error('socket hang up'); }; // made later, unseen now
    const t0 = Date.parse('2027-01-04T01:00:00Z');
    const r = await issueSeatKey(w.store, w.client, spec, w.store.grant(w.grant.id)!, seat, { now: () => t0 });
    expect(r.ok).toBe(false);
    expect(w.store.committed(w.grant.id)).toBe(2_000_000); // still counted
    w.client.create = realCreate;
    // inside the grace the seat waits (one mint per seat at a time)
    const soon = await issueSeatKey(w.store, w.client, spec, w.store.grant(w.grant.id)!, seat, { now: () => t0 + 5_000 });
    expect((soon as { refusal: string }).refusal).toBe('busy');
    // a sync long after: still unseen → still tracked (never dropped while the key could work)
    expect((await syncGrantKeys(w.store, w.client, w.grant.id, t0 + 600_000)).unresolved).toBe(1);
    expect(w.store.keys(w.grant.id)).toHaveLength(1);
    // past the grace the seat may ask again, but the unseen mint still holds its whole share (it may still work): no second
    // full key on the same seat (train review ③ — before, this minted a second $2 key: the budget counted twice)
    w.tick(120_000);
    const again = await issueSeatKey(w.store, w.client, spec, w.store.grant(w.grant.id)!, seat, { now: () => t0 + 120_000 });
    expect(!again.ok && again.refusal).toBe('seat-cap-reached');
    await late!(); // the provider finishes the lost create
    const s = await syncGrantKeys(w.store, w.client, w.grant.id, t0 + 130_000);
    expect(s.disabled).toBe(1);
    expect(w.or.keys.find((k) => k.name === `eln-class-001-${w.grant.id.replace(/^grant_/, '')}`)!.disabled).toBe(true);
    // now that the lost key is seen (switched off, nothing used), its share is free again: one key with the whole share
    const after = await issueSeatKey(w.store, w.client, spec, w.store.grant(w.grant.id)!, seat, { now: () => t0 + 131_000 });
    expect(after.ok).toBe(true);
    expect(w.store.keys(w.grant.id, { live: true })).toHaveLength(1);
    // past the class day an unseen mint is harmless and given back
  });

  test('Terra #44227 r3: key names never collide when an earlier reservation is given back (two mints in flight)', async () => {
    const w = world();
    const [a, b, c] = ['a', 'b', 'c'].map((n) => w.store.sheetSeat(w.grant.id, n));
    const exp = w.grant.expires_at;
    const r1 = w.store.reserveKey(w.grant.id, a!.id, 1, exp, 'class', 300);
    const r2 = w.store.reserveKey(w.grant.id, b!.id, 1, exp, 'class', 300);
    expect(r1.ok && r2.ok && [r1.name, r2.name]).toEqual([`class-001-${w.grant.id.replace(/^grant_/, '')}`, `class-002-${w.grant.id.replace(/^grant_/, '')}`]);
    w.store.dropKeyReservation((r1 as { id: string }).id); // the provider said no to class-001
    const r3 = w.store.reserveKey(w.grant.id, c!.id, 1, exp, 'class', 300);
    expect(r3.ok && r3.name).toBe(`class-003-${w.grant.id.replace(/^grant_/, '')}`); // not class-002 again
  });

  test('Terra #44400 ⓕ: two classes with the same prefix on one provider account never share a key name (a lost mint finds only its own)', () => {
    const w = world();
    const g2 = w.store.createGrant({ label: 'Another class', provider: 'openrouter', secretRef: 'openrouter-mgmt-sample', budgetMicros: 10_000_000, perSeatMicros: 1_000_000, expiresAt: w.grant.expires_at, allow: ['llm-key'], runsPerHour: 0, concurrent: 0, validFrom: null, keyPrefix: 'class' });
    const s1 = w.store.sheetSeat(w.grant.id, 'x');
    const s2 = w.store.sheetSeat(g2.id, 'x');
    const r1 = w.store.reserveKey(w.grant.id, s1.id, 1, w.grant.expires_at, 'class', 300);
    const r2 = w.store.reserveKey(g2.id, s2.id, 1, g2.expires_at, 'class', 300);
    expect(r1.ok && r2.ok).toBe(true);
    expect((r1 as { name: string }).name).not.toBe((r2 as { name: string }).name);
    expect((r1 as { name: string }).name.startsWith('class-001-')).toBe(true);
  });

  test('Terra #44227 r3: a key sheet replaces a world-readable file without ever being world-readable', () => {
    const dir = mkdtempSync(join(tmpdir(), 'sheet-'));
    const p = join(dir, 'class.csv');
    writeFileSync(p, 'old\n', { mode: 0o644 });
    writeSecretFile(p, 'seat,key\nsheet-001,sk-or-v1-x\n');
    expect(statSync(p).mode & 0o777).toBe(0o600);
    expect(readFileSync(p, 'utf8')).toContain('sheet-001');
  });

  test('Terra #44400 ⓐ: on Windows the key sheet is made owner-only (ACL) while still empty — the text never sits in a readable file', () => {
    const dir = mkdtempSync(join(tmpdir(), 'sheet-win-'));
    const p = join(dir, 'class.csv');
    const seen: Array<{ path: string; bytes: number }> = [];
    writeSecretFile(p, 'seat,key\nsheet-001,sk-or-v1-x\n', (tmp) => { seen.push({ path: tmp, bytes: statSync(tmp).size }); });
    expect(seen).toHaveLength(1);
    expect(seen[0]!.bytes).toBe(0);
    expect(readFileSync(p, 'utf8')).toContain('sheet-001');
    // a protect that fails leaves nothing behind
    expect(() => writeSecretFile(join(dir, 'b.csv'), 'x', () => { throw new Error('icacls failed'); })).toThrow('icacls failed');
    expect(existsSync(join(dir, 'b.csv'))).toBe(false);
  });

  test('workspace: a class grant makes its keys in the named provider workspace (slug → id, fence 2 = that workspace budget)', async () => {
    const or = fakeOpenRouter(() => Date.parse('2027-01-04T01:00:00Z'));
    const c = openRouterKeysClient(MGMT, { apiBase: API, fetch: or.fetch, workspace: 'sample-class-ws' });
    await c.create({ name: 'class-001', limitUsd: 0.5, expiresAt: '2027-01-04T14:59:59.000Z' });
    expect(or.creates).toEqual(['ws-class']);
    const bad = openRouterKeysClient(MGMT, { apiBase: API, fetch: or.fetch, workspace: 'nope' });
    await expect(bad.create({ name: 'x', limitUsd: 0.5, expiresAt: '2027-01-04T14:59:59.000Z' })).rejects.toThrow('not found');
  });

  test('GRANT-SEAT-RELEASE-EDGES: eln grant release with foreign owner does not claim removed; second class key stays listed; unsupported fallback works', async () => {
    const w = world();
    const g2 = w.store.createGrant({ label: 'Class Two', provider: 'openrouter', secretRef: 'openrouter-mgmt-sample', budgetMicros: 4_000_000, perSeatMicros: 2_000_000, expiresAt: w.grant.expires_at, allow: ['llm-key'], runsPerHour: 0, concurrent: 0 });
    const c2 = w.store.share(g2.id, 1, null).code;
    const f = (u: string | URL | Request, i?: RequestInit) => w.relay.handle(new Request(u, i));
    const r1 = await redeemCode(`${RELAY}/g/${w.code}`, { install: 'install-kim-0000', name: 'kim', seatsPath: w.seatsPath('kim'), fetch: f, onLlm: (llm, ctx) => applyClassLlm(llm, w.deps('kim'), ctx.grant) });
    const r2 = await redeemCode(`${RELAY}/g/${c2}`, { install: 'install-kim-0000', name: 'kim', seatsPath: w.seatsPath('kim'), fetch: f, onLlm: (llm, ctx) => applyClassLlm(llm, w.deps('kim'), ctx.grant) });
    expect(r1.ok && r2.ok).toBe(true);
    expect(readSeats(w.seatsPath('kim'))).toHaveLength(2);
    const outA: string[] = [];
    const relA = await releaseClassSeat({ seatsPath: w.seatsPath('kim'), codexDeps: w.deps('kim'), fetch: f, out: (s) => outA.push(s) });
    expect(relA.ok && relA.notOwner).toBe(true);
    expect(outA.join('\n')).not.toContain('removed');
    expect(readSeats(w.seatsPath('kim')).map((s) => s.grant)).toEqual([g2.id]);
    const outB: string[] = [];
    const relB = await releaseClassSeat({ seatsPath: w.seatsPath('kim'), codexDeps: w.deps('kim'), fetch: f, out: (s) => outB.push(s) });
    expect(relB.ok && !relB.notOwner).toBe(true);
    expect(outB.join('\n')).toContain('removed');
    expect(readSeats(w.seatsPath('kim'))).toEqual([]);
  });

  test('review r1: `eln grant end` — one key will not switch off → error audit row ⊕ exit 1 · run again → only that key retried, idempotent, exit 0', async () => {
    const w = world();
    for (const who of ['a', 'b']) await w.join(who);
    const dir = mkdtempSync(join(tmpdir(), 'grant-end-'));
    const auditPath = join(dir, 'audit.jsonl');
    const stuck = w.or.keys[0]!.hash; // 출처: 내부 문서 `COMPUTE-GRANT` §9i sim fixture
    let refuse = true;
    const flaky = openRouterKeysClient(MGMT, { apiBase: API, fetch: async (u: string, i: RequestInit) => (refuse && i.method === 'PATCH' && u.endsWith(`/${stuck}`) ? new Response('busy', { status: 503 }) : w.or.fetch(u, i)) }); // 출처: 내부 문서 `COMPUTE-GRANT` §9i sim fixture
    const lines: string[] = [];
    const first = await endClassSession({ store: w.store, grantId: w.grant.id, keysClient: async () => flaky, auditPath, out: (x) => lines.push(x) });
    expect(first.exitCode).toBe(1); // 출처: 내부 문서 `COMPUTE-GRANT` §9i sim fixture
    expect(first.keys).toEqual({ disabled: 1, failed: 1 }); // 출처: 내부 문서 `COMPUTE-GRANT` §9i sim fixture
    expect(lines.join('\n')).toContain('NOT switched off');
    expect(w.or.keys.filter((k) => !k.disabled).map((k) => k.hash)).toEqual([stuck]);
    let rows = readFileSync(auditPath, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    expect(rows.at(-1)).toMatchObject({ event: 'session-end', grant: w.grant.id, outcome: 'error', keysDisabled: 1, keysFailed: 1 }); // 출처: 내부 문서 `COMPUTE-GRANT` §9i sim fixture
    refuse = false;
    const again = await endClassSession({ store: w.store, grantId: w.grant.id, keysClient: async () => flaky, auditPath });
    expect(again).toMatchObject({ exitCode: 0, codes: 0, keys: { disabled: 1, failed: 0 } }); // 출처: 내부 문서 `COMPUTE-GRANT` §9i sim fixture
    const third = await endClassSession({ store: w.store, grantId: w.grant.id, keysClient: async () => flaky, auditPath });
    expect(third).toMatchObject({ exitCode: 0, codes: 0, keys: { disabled: 0, failed: 0 } }); // 출처: 내부 문서 `COMPUTE-GRANT` §9i sim fixture
    rows = readFileSync(auditPath, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    expect(rows.map((r) => r.outcome)).toEqual(['error', 'ok', 'ok']);
    expect(w.or.keys.every((k) => k.disabled)).toBe(true);
    expect((await endClassSession({ store: w.store, grantId: 'nope', keysClient: async () => flaky, auditPath })).exitCode).toBe(1); // 출처: 내부 문서 `COMPUTE-GRANT` §9i sim fixture
    rmSync(dir, { recursive: true, force: true });
  });

  test('review r1: release cannot undo Claude Code → said, not hidden · the seat goes back · `tools --undo claude-code` then works with no seat', async () => {
    const w = world();
    await w.join('kim');
    const seat = readSeats(w.seatsPath('kim'))[0]!; // 출처: 내부 문서 `COMPUTE-GRANT` §9i sim fixture
    const cd = { ...w.deps('kim'), platform: 'linux' as const, env: {} };
    applyClaudeCode({ relay: RELAY, token: seat.token, claudeModel: null, owner: seat.grant }, cd);
    const p = claudeSettingsPath(cd);
    const good = readFileSync(p, 'utf8');
    writeFileSync(p, `${good},,`);
    const f = (u: string | URL | Request, i?: RequestInit) => w.relay.handle(new Request(u, i));
    const lines: string[] = [];
    const rel = await releaseClassSeat({ seatsPath: w.seatsPath('kim'), codexDeps: cd, fetch: f, out: (x) => lines.push(x) });
    expect(rel.ok && rel.claudeCodeError).toContain('not valid JSON');
    expect(lines.join('\n')).toContain('eln grant tools --undo claude-code');
    expect(lines.join('\n')).not.toContain(seat.token);
    expect(readSeats(w.seatsPath('kim'))).toEqual([]);
    expect(undoClaudeCodeOnDevice({ seatsPath: w.seatsPath('kim'), codexDeps: cd }).ok).toBe(false);
    writeFileSync(p, good);
    expect(undoClaudeCodeOnDevice({ seatsPath: w.seatsPath('kim'), codexDeps: cd })).toEqual({ ok: true, message: 'Claude Code settings restored.' });
    expect(existsSync(p)).toBe(false);
    expect(undoClaudeCodeOnDevice({ seatsPath: w.seatsPath('kim'), codexDeps: cd })).toEqual({ ok: true, message: 'Claude Code had no class setup.' });
  });

  test('review r1: `eln grant tools` with several seats picks the relay seat, whatever the order in seats.json', () => {
    const base = { relay: RELAY, token: 't', from: 'x', jobs: ['llm-key'], until: '2027-01-04', redeemedAt: '2027-01-04', benefit: { kind: 'provider-credential', name: 'n', until: '2027-01-04' } };
    const llm = (provider: string) => ({ provider, envKey: 'OPENROUTER_API_KEY', profile: 'p', providerId: 'i', model: 'm' });
    const keySeat = { ...base, grant: 'g_key', seat: 's1', llm: llm('openrouter') };
    const relaySeat = { ...base, grant: 'g_relay', seat: 's2', llm: llm('openrouter-relay') };
    const gpuSeat = { ...base, grant: 'g_gpu', seat: 's3', benefit: { kind: 'credits', name: 'n', until: '2027-01-04' } };
    expect(classToolsSeat([gpuSeat, keySeat, relaySeat])).toEqual({ seat: relaySeat, relay: true });
    expect(classToolsSeat([relaySeat, keySeat])).toEqual({ seat: relaySeat, relay: true });
    expect(classToolsSeat([keySeat])).toEqual({ seat: keySeat, relay: false });
    expect(classToolsSeat([gpuSeat])).toBeNull();
  });

  test('GRANT-SEAT-RELEASE-EDGES: seat-file write failure releases the seat on the relay instead of leaving it counted', async () => {
    const w = world();
    const f = (u: string | URL | Request, i?: RequestInit) => w.relay.handle(new Request(u, i));
    const dir = mkdtempSync(join(tmpdir(), 'seat-lock-'));
    try {
      const sp = join(dir, 'seats.json');
      // Corrupt seats.json after pending key or block rewrite: make a directory at tmp rename target is harder, so inject corrupt read on second updateState via custom fetch
      const corruptAfterRedeem = async (u: string | URL | Request, i?: RequestInit) => {
        const res = await f(u, i);
        if (String(u).endsWith('/v1/grant/redeem')) writeFileSync(sp, '{corrupt');
        return res;
      };
      const res = await redeemCode(`${RELAY}/g/${w.code}`, { install: 'install-kim-0000', name: 'kim', seatsPath: sp, fetch: corruptAfterRedeem, onLlm: async () => ({ ok: true }) });
      expect(!res.ok && res.code).toBe('seat-file');
      expect(w.store.seatsUsed(w.code)).toBe(0);
      expect(w.or.keys.every((k) => k.disabled)).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
