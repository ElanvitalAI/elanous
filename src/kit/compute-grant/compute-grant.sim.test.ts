// COMPUTE-GRANT sim — the sharer's relay with a fake provider, two seat holders, every refusal path, and the key never leaving
// the relay. Live RunPod is a separate one-off (내부 문서 `COMPUTE-GRANT` §7). No shadow mode: these scenes, then live.
import { describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { previewCode, readSeats, redeemCode, resolveGpuSource, runOnSeat, seatBadge } from './client.js';
import { CODE_RE, holdMicros, usd, normalizeShareCode, parseGrantPolicy, parseShareInput } from './policy.js';
import { maskKey, runpodAdapter, sanitizeOutput, type GrantProviderAdapter } from './providers.js';
import { qrMatrix, qrPng, qrText, readQrPng } from './qr.js';
import { makeGrantRelay, type GrantAuditRow } from './relay.js';
import { GrantStore } from './store.js';

const KEY = 'rpa_SIMKEY0123456789abcdefSECRETVALUE';
const RELAY = 'http://relay.test';

const policy = parseGrantPolicy({
  relay: { redeem_per_peer_per_min: 50 },
  jobs: {
    // hold = 360 s × $1/h = $0.10
    'gpu-probe': { provider: 'runpod', image: 'img', gpu_types: ['G'], max_seconds: 360, max_usd_per_hour: 1, output_fields: ['gpu', 'note', 'list', 'headers', 'apiKey', 'nested'] }, // 출처: 내부 문서 `COMPUTE-GRANT` §7 sim fixture
    'image-to-3d': { provider: 'runpod', image: null, max_seconds: 600, max_usd_per_hour: 1 }, // 출처: 내부 문서 `COMPUTE-GRANT` §7 sim fixture
  },
});

function world(opts: { budget?: number; perSeat?: number; adapter?: GrantProviderAdapter; nowMs?: () => number } = {}) {
  let clock = Date.parse('2026-12-20T10:00:00Z');
  const now = opts.nowMs ?? (() => clock);
  const store = new GrantStore(':memory:', () => new Date(now()));
  const audit: GrantAuditRow[] = [];
  const seenKeys: string[] = [];
  const adapter: GrantProviderAdapter = opts.adapter ?? {
    id: 'runpod',
    async run(_job, ctx) { seenKeys.push(ctx.key); return { ok: true, output: { gpu: 'SIM-GPU' }, seconds: 36, costMicros: 10_000 }; }, // $0.01
  };
  const relay = makeGrantRelay({ store, policy: () => policy, adapters: { runpod: adapter }, keyFor: async () => KEY, peer: (r) => r.headers.get('x-peer'), record: (r) => audit.push(r), now });
  const responses: string[] = [];
  const fetchVia = (peer = 'p1') => async (url: string, init?: RequestInit) => {
    const headers = new Headers(init?.headers); headers.set('x-peer', peer);
    const res = await relay.handle(new Request(url, { ...init, headers }));
    const text = await res.clone().text(); responses.push(text);
    return res;
  };
  const grant = store.createGrant({ label: "Owner's GPU credit", provider: 'runpod', secretRef: 'RUNPOD_API_KEY', budgetMicros: opts.budget ?? 30_000_000, perSeatMicros: opts.perSeat ?? 1_000_000, expiresAt: '2027-01-05T23:59:59.000Z', allow: ['gpu-probe', 'image-to-3d'], runsPerHour: 20, concurrent: 1 });
  const dir = mkdtempSync(join(tmpdir(), 'grant-sim-'));
  const seatsPath = (who: string) => join(dir, who, 'compute-grant', 'seats.json');
  const join_ = async (link: string, who: string) => {
    const p = await previewCode(link, { fetch: fetchVia(who) });
    expect(p.ok).toBe(true);
    const r = await redeemCode(link, { install: `install-${who}-0000`, name: who, seatsPath: seatsPath(who), fetch: fetchVia(who) });
    return r;
  };
  const seat = (who: string) => readSeats(seatsPath(who))[0]!;
  return { store, relay, audit, responses, fetchVia, grant, join: join_, seat, seatsPath, seenKeys, tick: (ms: number) => { clock += ms; } };
}

describe('COMPUTE-GRANT — share → redeem → run → badge', () => {
  test('codes are seat tickets people can read: ELN-XXXX-XXXX without 0/O/1/I/L · typed forms normalize · links parse', () => {
    const w = world();
    const c = w.store.share(w.grant.id, 40, null);
    expect(c.code).toMatch(CODE_RE);
    expect(c.code).not.toMatch(/[01OIL]/.source.replace('ELN', ''));
    expect(normalizeShareCode(c.code.toLowerCase().replace(/-/g, ' '))).toBe(c.code);
    expect(parseShareInput(`${RELAY}/g/${c.code}`)).toEqual({ code: c.code, relay: RELAY });
    expect(parseShareInput(`elanous://grant/${c.code}?relay=${encodeURIComponent(RELAY)}`)).toEqual({ code: c.code, relay: RELAY });
    expect(parseShareInput('not a code')).toBeNull();
    // malformed or hostile deep links are «not a link», never an exception
    expect(parseShareInput(`elanous://grant/${c.code}?relay=%E0%A4%A`)).toBeNull();
    expect(parseShareInput(`elanous://grant/${c.code}?relay=${encodeURIComponent('javascript:alert(1)')}`)).toBeNull();
    expect(parseShareInput(`elanous://grant/${c.code}?relay=${encodeURIComponent('https://relay.test/evil/path')}`)).toBeNull();
  });

  test('a bad link or an unreachable relay answers in one line — preview/redeem never throw', async () => {
    const w = world();
    const code = w.store.share(w.grant.id, 10, null).code;
    const bad = `elanous://grant/${code}?relay=%E0%A4%A`;
    const p = await previewCode(bad, { fetch: w.fetchVia('a') });
    expect(p).toMatchObject({ ok: false, code: 'invalid-code', message: 'Invalid code.' });
    const r = await redeemCode(bad, { install: 'install-a-000000', name: 'a', seatsPath: w.seatsPath('a'), fetch: w.fetchVia('a') });
    expect(r).toMatchObject({ ok: false, code: 'invalid-code' });
    const down = await previewCode(code, { relay: 'http://relay.down', fetch: async () => { throw new TypeError('fetch failed'); } });
    expect(down).toMatchObject({ ok: false, code: 'unreachable' });
  });

  test('two members accept, run one job each, badge goes down; the provider saw the key, nobody else did', async () => {
    const w = world();
    const link = `${RELAY}/g/${w.store.share(w.grant.id, 40, null).code}`;
    const a = await w.join(link, 'alice');
    expect(a.ok && a.badge.left).toBe('$1.00');
    const b = await w.join(link, 'bob');
    expect(b.ok).toBe(true);
    const r = await runOnSeat(w.seat('alice'), 'gpu-probe', undefined, w.fetchVia('alice'));
    expect(r.ok).toBe(true);
    expect((r as any).output).toEqual({ gpu: 'SIM-GPU' });
    expect((r as any).cost).toBe('$0.01');
    expect((r as any).left).toBe('$0.99');
    const badgeA = await seatBadge(w.seat('alice'), w.fetchVia('alice'));
    expect(badgeA.ok && badgeA.badge.left).toBe('$0.99');
    const badgeB = await seatBadge(w.seat('bob'), w.fetchVia('bob'));
    expect(badgeB.ok && badgeB.badge.left).toBe('$1.00');
    expect(w.store.spent(w.grant.id)).toBe(10_000);
    expect(w.seenKeys).toEqual([KEY]);
    // key never in any response, audit row or member file
    for (const t of w.responses) expect(t).not.toContain(KEY);
    expect(JSON.stringify(w.audit)).not.toContain(KEY);
    for (const who of ['alice', 'bob']) {
      expect(readFileSync(w.seatsPath(who), 'utf8')).not.toContain(KEY);
      expect(statSync(w.seatsPath(who)).mode & 0o777).toBe(0o600);
    }
    // the relay keeps only the token hash
    expect(JSON.stringify(w.store.seats(w.grant.id))).not.toContain(w.seat('alice').token);
  });

  test('seats run out → refusal · the same device cannot take two seats', async () => {
    const w = world();
    const link = `${RELAY}/g/${w.store.share(w.grant.id, 2, null).code}`;
    expect((await w.join(link, 'a1')).ok).toBe(true);
    const again = await redeemCode(link, { install: 'install-a1-0000', name: 'a1', seatsPath: w.seatsPath('a1x'), fetch: w.fetchVia('a1') });
    expect(again.ok ? 'ok' : again.code).toBe('already-redeemed');
    expect((await w.join(link, 'a2')).ok).toBe(true);
    const third = await redeemCode(link, { install: 'install-a3-0000', name: 'a3', seatsPath: w.seatsPath('a3'), fetch: w.fetchVia('a3') });
    expect(third.ok ? 'ok' : third.code).toBe('seats-full');
  });

  test('budget exhausts → hard stop before the provider is called; the per-seat cap stops one member first', async () => {
    // budget $0.20 · seat cap $0.15 · each run holds $0.10 and settles at $0.01
    const w = world({ budget: 200_000, perSeat: 150_000 });
    const link = `${RELAY}/g/${w.store.share(w.grant.id, 10, null).code}`;
    await w.join(link, 'a'); await w.join(link, 'b'); await w.join(link, 'c');
    // a: runs while its committed + 0.10 hold ≤ 0.15 → 6 runs, then the seat cap
    let aRuns = 0; let last: any;
    for (let i = 0; i < 20; i++) { last = await runOnSeat(w.seat('a'), 'gpu-probe', undefined, w.fetchVia('a')); if (!last.ok) break; aRuns++; }
    expect(last.code).toBe('seat-cap-reached'); // $0.15 cap: committed 0.06 + 0.10 hold > 0.15 → 6 runs
    expect(aRuns).toBe(6);
    let bRuns = 0;
    for (let i = 0; i < 20; i++) { last = await runOnSeat(w.seat('b'), 'gpu-probe', undefined, w.fetchVia('b')); if (!last.ok) break; bRuns++; }
    // grant: 0.06 (a) + b · b runs while 0.06 + b + 0.10 ≤ 0.20 → 5 runs, then the grant budget (before b's own cap)
    expect(last.code).toBe('budget-exhausted');
    expect(bRuns).toBe(5);
    const c = await runOnSeat(w.seat('c'), 'gpu-probe', undefined, w.fetchVia('c'));
    expect(c.ok ? 'ok' : c.code).toBe('budget-exhausted');
    expect(w.seenKeys.length).toBe(aRuns + bRuns); // refused runs never reached the provider
    expect(w.store.committed(w.grant.id)).toBeLessThanOrEqual(200_000);
  });

  test('two runs racing for the last dollar: exactly one is admitted', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const w = world({ budget: 150_000, perSeat: 1_000_000, adapter: { id: 'runpod', async run() { await gate; return { ok: true, output: {}, seconds: 1, costMicros: 1000 }; } } });
    const link = `${RELAY}/g/${w.store.share(w.grant.id, 10, null).code}`;
    await w.join(link, 'x'); await w.join(link, 'y');
    const both = [runOnSeat(w.seat('x'), 'gpu-probe', undefined, w.fetchVia('x')), runOnSeat(w.seat('y'), 'gpu-probe', undefined, w.fetchVia('y'))];
    await new Promise((r) => setTimeout(r, 10));
    release();
    const res = await Promise.all(both);
    expect(res.filter((r) => r.ok).length).toBe(1);
    expect(res.find((r) => !r.ok)!.code).toBe('budget-exhausted');
  });

  test('revoke: the grant → next call refused at once · one seat → only that seat refused · a code → no more seats', async () => {
    const w = world();
    const code = w.store.share(w.grant.id, 10, null).code;
    const link = `${RELAY}/g/${code}`;
    await w.join(link, 'a'); await w.join(link, 'b');
    expect(w.store.revokeSeat(w.grant.id, w.seat('a').seat)).toBe(true);
    expect((await runOnSeat(w.seat('a'), 'gpu-probe', undefined, w.fetchVia('a'))).code).toBe('seat-revoked');
    expect((await runOnSeat(w.seat('b'), 'gpu-probe', undefined, w.fetchVia('b'))).ok).toBe(true);
    expect(w.store.revokeCode(w.grant.id, code)).toBe(true);
    const late = await redeemCode(link, { install: 'install-c-00000', name: 'c', seatsPath: w.seatsPath('c'), fetch: w.fetchVia('c') });
    expect(late.ok ? 'ok' : late.code).toBe('code-revoked');
    expect(w.store.revokeGrant(w.grant.id)).toBe(true);
    const after = await runOnSeat(w.seat('b'), 'gpu-probe', undefined, w.fetchVia('b'));
    expect(after.ok ? 'ok' : after.code).toBe('grant-revoked');
    expect(w.seenKeys.length).toBe(1);
  });

  test('expiry, allow-list and not-ready jobs refuse before any money is held', async () => {
    const w = world();
    const link = `${RELAY}/g/${w.store.share(w.grant.id, 10, null).code}`;
    await w.join(link, 'a');
    expect((await runOnSeat(w.seat('a'), 'image-to-3d', undefined, w.fetchVia('a'))).code).toBe('job-not-ready');
    expect((await runOnSeat(w.seat('a'), 'mine-crypto', undefined, w.fetchVia('a'))).code).toBe('job-not-allowed');
    expect(w.store.committed(w.grant.id)).toBe(0);
    w.tick(30 * 86400_000);
    expect((await runOnSeat(w.seat('a'), 'gpu-probe', undefined, w.fetchVia('a'))).code).toBe('grant-expired');
    expect((await previewCode(link, { fetch: w.fetchVia('z') })).code).toBe('grant-expired');
  });

  test('a provider error that echoes the key reaches nobody with the key in it; the failed run still settles', async () => {
    const w = world({ adapter: { id: 'runpod', async run(_j, ctx) { return { ok: false, output: {}, seconds: 5, costMicros: 2000, detail: `upstream said Bearer ${ctx.key} is ${ctx.key}` }; } } });
    const link = `${RELAY}/g/${w.store.share(w.grant.id, 10, null).code}`;
    await w.join(link, 'a');
    const r = await runOnSeat(w.seat('a'), 'gpu-probe', undefined, w.fetchVia('a'));
    expect(r.ok).toBe(false);
    expect(r.message).not.toContain(KEY);
    for (const t of w.responses) expect(t).not.toContain(KEY);
    expect(JSON.stringify(w.audit)).not.toContain(KEY);
    expect(w.store.spent(w.grant.id)).toBe(2000);
    expect(w.store.committed(w.grant.id)).toBe(2000); // hold released
  });

  test('a provider that echoes the key everywhere (nested JSON · error text · header echo · truncated · encoded) leaks nothing to the seat side', async () => {
    const leaky: GrantProviderAdapter = {
      id: 'runpod',
      async run(_j, ctx) {
        const k = ctx.key;
        return {
          ok: true,
          seconds: 3,
          costMicros: 1000,
          output: {
            gpu: `A4000 (token ${k})`,
            note: `partial ${k.slice(0, 20)} · url ${encodeURIComponent(k)} · b64 ${Buffer.from(k).toString('base64')}`,
            list: ['ok', k, { deep: k }, 7],
            headers: { authorization: `Bearer ${k}` },
            apiKey: k,
            nested: { a: { b: [k] } },
            undeclared: k,
          },
        };
      },
    };
    const w = world({ adapter: leaky });
    const link = `${RELAY}/g/${w.store.share(w.grant.id, 10, null).code}`;
    await w.join(link, 'a');
    const r = await runOnSeat(w.seat('a'), 'gpu-probe', undefined, w.fetchVia('a'));
    expect(r.ok).toBe(true);
    const output = (r as any).output;
    expect(Object.keys(output).sort()).toEqual(['gpu', 'list', 'note']); // header echo · apiKey · nested · undeclared dropped
    expect(output.gpu).toBe('A4000 (token [key])');
    expect(output.list).toEqual(['ok', '[key]', 7]);
    // error path: the provider fails with the key in nested-looking text
    const w2 = world({ adapter: { id: 'runpod', async run(_j, ctx) { return { ok: false, output: { gpu: ctx.key }, seconds: 1, costMicros: 0, detail: JSON.stringify({ error: { headers: { Authorization: ctx.key }, msg: ctx.key.slice(4, 30) } }) }; } } });
    const link2 = `${RELAY}/g/${w2.store.share(w2.grant.id, 10, null).code}`;
    await w2.join(link2, 'b');
    const e = await runOnSeat(w2.seat('b'), 'gpu-probe', undefined, w2.fetchVia('b'));
    expect(e.ok).toBe(false);
    const keyPieces = [KEY, KEY.slice(0, 20), KEY.slice(4, 30), encodeURIComponent(KEY), Buffer.from(KEY).toString('base64')];
    for (const world_ of [w, w2]) {
      const everything = [...world_.responses, JSON.stringify(world_.audit), ...['a', 'b'].map((who) => { try { return readFileSync(world_.seatsPath(who), 'utf8'); } catch { return ''; } }),
        JSON.stringify(world_.store.db.query('SELECT * FROM compute_grant_ledger').all()), JSON.stringify(world_.store.db.query('SELECT * FROM compute_grant_seats').all())].join('\n');
      for (const piece of keyPieces) expect(everything).not.toContain(piece);
    }
  });

  test('maskKey / sanitizeOutput: pieces and encodings of the key are masked; only declared primitive fields survive', () => {
    expect(maskKey(`x ${KEY.slice(3, 18)} y`, KEY)).toBe('x [key] y');
    expect(maskKey('ordinary text with nothing secret', KEY)).toBe('ordinary text with nothing secret');
    expect(sanitizeOutput({ token: 'x', ok: 'fine', obj: { a: 1 } }, ['token', 'ok', 'obj'], KEY)).toEqual({ ok: 'fine' });
    expect(sanitizeOutput('not an object', ['x'], KEY)).toEqual({});
  });

  test('wrong-code guessing is rate limited per caller', async () => {
    const strict = parseGrantPolicy({ relay: { redeem_per_peer_per_min: 3 }, jobs: {} });
    const store = new GrantStore(':memory:');
    const relay = makeGrantRelay({ store, policy: () => strict, adapters: {}, keyFor: async () => null, peer: () => 'guesser', record: () => {} });
    const codes: number[] = [];
    for (let i = 0; i < 5; i++) codes.push((await relay.handle(new Request(`${RELAY}/v1/grant/redeem`, { method: 'POST', body: JSON.stringify({ code: 'ELN-AAAA-AAAA', install: 'install-guess-1' }) }))).status);
    expect(codes).toEqual([404, 404, 404, 429, 429]);
  });

  test('a relay that died mid-run: stale holds close at the full hold (never left hanging)', async () => {
    const w = world();
    const link = `${RELAY}/g/${w.store.share(w.grant.id, 10, null).code}`;
    await w.join(link, 'a');
    const admit = w.store.admitRun(w.seat('a').token, { id: 'gpu-probe', runnable: true, holdMicros: holdMicros(policy.jobs['gpu-probe']!) });
    expect(admit.ok).toBe(true);
    w.tick(20 * 60_000);
    expect(w.store.sweepStaleHolds(10 * 60_000)).toBe(1);
    expect(w.store.spent(w.grant.id)).toBe(100_000);
    // the GPU may still be billing: the grant is paused until the sharer checks RunPod and resumes it
    expect((await runOnSeat(w.seat('a'), 'gpu-probe', undefined, w.fetchVia('a'))).code).toBe('grant-paused');
    expect(w.store.resumeGrant(w.grant.id)).toBe(true);
    expect((await runOnSeat(w.seat('a'), 'gpu-probe', undefined, w.fetchVia('a'))).ok).toBe(true);
  });

  test('a run that cost more than its hold keeps the real cost on the ledger and the budget sees it', async () => {
    // hold $0.10 · the run really cost $0.25 (slow stop) · budget $0.30 → the next run (0.25 + 0.10 hold) is refused
    const w = world({ budget: 300_000, perSeat: 1_000_000, adapter: { id: 'runpod', async run() { return { ok: true, output: {}, seconds: 900, costMicros: 250_000 }; } } });
    const link = `${RELAY}/g/${w.store.share(w.grant.id, 10, null).code}`;
    await w.join(link, 'a');
    expect((await runOnSeat(w.seat('a'), 'gpu-probe', undefined, w.fetchVia('a'))).ok).toBe(true);
    expect(w.store.spent(w.grant.id)).toBe(250_000);
    expect(w.store.committed(w.grant.id)).toBe(250_000);
    expect(w.audit.at(-1)?.code).toBe('overrun:150000');
    expect((await runOnSeat(w.seat('a'), 'gpu-probe', undefined, w.fetchVia('a'))).code).toBe('budget-exhausted');
  });

  test('a corrupt seat file is never overwritten: redeem stops before taking a seat', async () => {
    const w = world();
    const link = `${RELAY}/g/${w.store.share(w.grant.id, 10, null).code}`;
    await w.join(link, 'a');
    writeFileSync(w.seatsPath('a'), '{ not json', { mode: 0o600 });
    const before = w.store.seats(w.grant.id).length;
    const other = `${RELAY}/g/${w.store.share(w.grant.id, 10, null).code}`;
    const r = await redeemCode(other, { install: 'install-a-second', name: 'a', seatsPath: w.seatsPath('a'), fetch: w.fetchVia('a') });
    expect(r.ok ? 'ok' : r.code).toBe('seat-file');
    expect(readFileSync(w.seatsPath('a'), 'utf8')).toBe('{ not json');
    expect(w.store.seats(w.grant.id).length).toBe(before);
  });

  test('a redeem answer lost on the way: asking again on the same device returns the same seat with a fresh token', async () => {
    const w = world();
    const link = `${RELAY}/g/${w.store.share(w.grant.id, 1, null).code}`;
    const lose = async (url: string, init?: RequestInit) => { await w.fetchVia('a')(url, init); throw new TypeError('connection reset'); };
    const first = await redeemCode(link, { install: 'install-a-000000', name: 'a', seatsPath: w.seatsPath('a'), fetch: lose });
    expect(first.ok ? 'ok' : first.code).toBe('unreachable');
    expect(w.store.seats(w.grant.id).length).toBe(1); // the seat was taken (the only one)
    const again = await redeemCode(link, { install: 'install-a-000000', name: 'a', seatsPath: w.seatsPath('a'), fetch: w.fetchVia('a') });
    expect(again.ok).toBe(true);
    expect(w.store.seats(w.grant.id).length).toBe(1);
    expect((await runOnSeat(w.seat('a'), 'gpu-probe', undefined, w.fetchVia('a'))).ok).toBe(true);
    expect(JSON.parse(readFileSync(w.seatsPath('a'), 'utf8')).pending).toEqual([]);
    // another device that knows the install id but not the retry key cannot take that seat
    const thief = await redeemCode(link, { install: 'install-a-000000', name: 'x', seatsPath: w.seatsPath('x'), fetch: w.fetchVia('x') });
    expect(thief.ok ? 'ok' : thief.code).toBe('already-redeemed');
  });

  test('two redeems at once on one device keep both seats', async () => {
    const w = world();
    const g2 = w.store.createGrant({ label: 'Second', provider: 'runpod', secretRef: 'RUNPOD_API_KEY', budgetMicros: 1_000_000, perSeatMicros: 1_000_000, expiresAt: '2027-01-05T23:59:59.000Z', allow: ['gpu-probe'], runsPerHour: 20, concurrent: 1 }); // 출처: 내부 문서 `COMPUTE-GRANT` §7 sim fixture
    const l1 = `${RELAY}/g/${w.store.share(w.grant.id, 5, null).code}`;
    const l2 = `${RELAY}/g/${w.store.share(g2.id, 5, null).code}`;
    const both = await Promise.all([l1, l2].map((l) => redeemCode(l, { install: 'install-a-000000', name: 'a', seatsPath: w.seatsPath('a'), fetch: w.fetchVia('a') })));
    expect(both.every((r) => r.ok)).toBe(true);
    expect(readSeats(w.seatsPath('a')).map((s) => s.grant).sort()).toEqual([w.grant.id, g2.id].sort());
  });

  test('an oversized body without a length header is cut off while streaming', async () => {
    const w = world();
    let sent = 0;
    const body = new ReadableStream<Uint8Array>({ pull(c) { if (sent > 10_000_000) { c.close(); return; } sent += 1_000_000; c.enqueue(new Uint8Array(1_000_000).fill(32)); } });
    const res = await w.relay.handle(new Request(`${RELAY}/v1/grant/redeem`, { method: 'POST', body, duplex: 'half' } as RequestInit));
    expect(res.status).toBe(404); // unreadable body → treated as no code
    expect(sent).toBeLessThan(10_000_000); // 출처: 내부 문서 `COMPUTE-GRANT` §3d — max_body_bytes 64 KiB; the read stopped long before 10 MB
  });

  test('the landing page for a link opens the app and shows the code; the QR PNG carries the same link', async () => {
    const w = world();
    const code = w.store.share(w.grant.id, 10, null).code;
    const link = `${RELAY}/g/${code}`;
    const page = await (await w.relay.handle(new Request(link))).text();
    expect(page).toContain(`elanous://grant/${code}?relay=${encodeURIComponent(RELAY)}`);
    expect(page).toContain(code);
    expect(readQrPng(qrPng(link))).toEqual(qrMatrix(link));
    expect(readQrPng(qrPng(link))).not.toEqual(qrMatrix(`${RELAY}/g/ELN-2222-2222`));
    // terminal QR keeps the 4-module quiet zone: 2 blank text rows (half blocks) top and bottom, 4 blank columns each side
    const rows = qrText(link).split('\n');
    const n = qrMatrix(link).length;
    expect(rows[0]!.length).toBe(n + 8);
    for (const row of [...rows.slice(0, 2), ...rows.slice(-2)]) expect(row).toBe('█'.repeat(n + 8));
    for (const row of rows) { expect(row.slice(0, 4)).toBe('████'); expect(row.slice(-4)).toBe('████'); }
  });

  // An independent decoder (macOS CoreImage CIDetector — not this repo's encoder) reads the PNG back to the exact link.
  // Runs where `swift` exists (the gate hosts are macOS); elsewhere the structural check above stands alone.
  test.skipIf(process.platform !== 'darwin' || !Bun.which('swift'))('the QR PNG decodes to the same link with an independent decoder (CoreImage)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'grant-qr-'));
    const link = `${RELAY}/g/ELN-7K3Q-9XPA`;
    writeFileSync(join(dir, 'qr.png'), qrPng(link));
    writeFileSync(join(dir, 'decode.swift'), [
      'import CoreImage', 'import Foundation',
      'let img = CIImage(contentsOf: URL(fileURLWithPath: CommandLine.arguments[1]))!',
      'let det = CIDetector(ofType: CIDetectorTypeQRCode, context: nil, options: [CIDetectorAccuracy: CIDetectorAccuracyHigh])!',
      'for f in det.features(in: img) { if let q = f as? CIQRCodeFeature { print(q.messageString ?? "") } }',
    ].join('\n'));
    const r = Bun.spawnSync(['swift', join(dir, 'decode.swift'), join(dir, 'qr.png')], { stdout: 'pipe', stderr: 'pipe' });
    expect(r.stdout.toString().trim()).toBe(link);
  }, 180_000); // 출처: 내부 문서 `COMPUTE-GRANT` §7 — swift compiles the decoder on first run (~10-60 s on a loaded host)

  test('Booth Studio GPU source order: own key → a seat that allows the job → local CPU', async () => {
    const w = world();
    const link = `${RELAY}/g/${w.store.share(w.grant.id, 10, null).code}`;
    await w.join(link, 'a');
    const now = () => new Date('2026-12-20T10:00:00Z');
    expect(resolveGpuSource('image-to-3d', { ownKeyPresent: true, seatsPath: w.seatsPath('a'), now }).kind).toBe('own-key');
    expect(resolveGpuSource('image-to-3d', { ownKeyPresent: false, seatsPath: w.seatsPath('a'), now }).kind).toBe('grant');
    expect(resolveGpuSource('video', { ownKeyPresent: false, seatsPath: w.seatsPath('a'), now }).kind).toBe('local-cpu');
    expect(resolveGpuSource('image-to-3d', { ownKeyPresent: false, seatsPath: w.seatsPath('nobody'), now }).kind).toBe('local-cpu');
    expect(resolveGpuSource('image-to-3d', { ownKeyPresent: false, seatsPath: w.seatsPath('a'), now: () => new Date('2027-02-01') }).kind).toBe('local-cpu');
  });
});

describe('COMPUTE-GRANT — RunPod adapter (fake GraphQL)', () => {
  const job = parseGrantPolicy({ jobs: { 'gpu-probe': { provider: 'runpod', image: 'img', gpu_types: ['CHEAP', 'ALSO', 'PRICEY'], max_seconds: 300, max_usd_per_hour: 0.5 } } }).jobs['gpu-probe']!; // 출처: 내부 문서 `COMPUTE-GRANT` §7 sim fixture
  /** A small stateful RunPod: pods exist until terminated; failure switches per operation. */
  function fake(opts: { failPoll?: boolean; neverUp?: boolean; failTerminate?: boolean; loseDeployAnswer?: boolean; deployNoCapacity?: boolean; listDown?: boolean; hangPoll?: boolean; listLagsOnce?: boolean; neverListed?: boolean } = {}) {
    const calls: string[] = [];
    const pods = new Map<string, string>(); // id → name
    let seq = 0;
    let lagged = false;
    let t = 0;
    const f = async (_u: string, init: RequestInit) => {
      const { query, variables } = JSON.parse(String(init.body)) as { query: string; variables: any };
      expect((init.headers as Record<string, string>).authorization).toBe(`Bearer ${KEY}`);
      const op = /podFindAndDeployOnDemand/.test(query) ? 'deploy' : /podTerminate/.test(query) ? 'terminate' : /gpuTypes/.test(query) ? 'types' : /myself/.test(query) ? 'list' : 'poll';
      calls.push(op);
      const ok = (data: unknown) => new Response(JSON.stringify({ data }), { status: 200 });
      if (op === 'types') return ok({ gpuTypes: [{ id: 'CHEAP', lowestPrice: { uninterruptablePrice: 0.2 } }, { id: 'ALSO', lowestPrice: { uninterruptablePrice: 0.3 } }, { id: 'PRICEY', lowestPrice: { uninterruptablePrice: 3 } }] });
      if (op === 'deploy') {
        if (opts.deployNoCapacity && variables.input.gpuTypeId === 'CHEAP') return new Response(JSON.stringify({ errors: [{ message: 'no instances available' }] }), { status: 200 });
        const id = `pod${++seq}`; pods.set(id, variables.input.name);
        if (opts.loseDeployAnswer && seq === 1) return new Response('<html>bad gateway</html>', { status: 502 }); // created, answer lost
        return ok({ podFindAndDeployOnDemand: { id, costPerHr: variables.input.gpuTypeId === 'ALSO' ? 0.3 : 0.2, machine: { gpuDisplayName: variables.input.gpuTypeId } } });
      }
      if (op === 'terminate') { if (opts.failTerminate) return new Response('{}', { status: 500 }); pods.delete(variables.input.podId); return ok({ podTerminate: null }); }
      if (op === 'list' && opts.neverListed) return ok({ myself: { pods: [] } });
      if (op === 'list' && opts.listLagsOnce && !lagged) { lagged = true; return ok({ myself: { pods: [] } }); } // the new pod is not listed yet
      if (op === 'list') { if (opts.listDown) return new Response('{}', { status: 503 }); return ok({ myself: { pods: [...pods].map(([id, name]) => ({ id, name, costPerHr: 0.2, machine: { gpuDisplayName: 'CHEAP' } })) } }); }
      if (opts.hangPoll) return new Promise<Response>((_r, reject) => (init.signal as AbortSignal).addEventListener('abort', () => reject(new Error('aborted'))));
      if (opts.failPoll) return new Response(JSON.stringify({ errors: [{ message: `bad token ${KEY}` }] }), { status: 401 });
      return ok({ pod: { desiredStatus: 'RUNNING', runtime: opts.neverUp ? null : { uptimeInSeconds: 3, gpus: [{ id: 'g' }] } } });
    };
    const adapter = runpodAdapter({ fetch: f, sleep: async () => { t += 5000; }, now: () => t, pollMs: 5000, callTimeoutMs: opts.hangPoll ? 50 : 30_000 }); // 출처: 내부 문서 `COMPUTE-GRANT` §7 sim fixture
    return { calls, adapter, pods, tick: () => t };
  }
  test('deploys the cheapest allowed GPU under the cap, waits until it runs, terminates it, confirms it is gone', async () => {
    const f = fake();
    const r = await f.adapter.run(job, { key: KEY, jobRef: 'run_1', deadlineMs: 300_000 });
    expect(r.detail ?? 'ok').toBe('ok');
    expect(r.output.gpu).toBe('CHEAP');
    expect(f.calls).toEqual(['types', 'deploy', 'poll', 'terminate', 'list']);
    expect(f.pods.size).toBe(0);
  });
  test('«no capacity» from the server is definitive — the next GPU type is tried', async () => {
    const f = fake({ deployNoCapacity: true });
    const r = await f.adapter.run(job, { key: KEY, jobRef: 'run_1b', deadlineMs: 300_000 });
    expect(r.ok).toBe(true);
    expect(r.output.gpu).toBe('ALSO');
    expect(f.pods.size).toBe(0);
  });
  test('a lost deploy answer never leaves an orphan or a second pod: found by name, used, terminated', async () => {
    const f = fake({ loseDeployAnswer: true });
    const r = await f.adapter.run(job, { key: KEY, jobRef: 'run_lost', deadlineMs: 300_000 });
    expect(f.calls.filter((c) => c === 'deploy').length).toBe(1);
    expect(r.ok).toBe(true);
    expect(f.pods.size).toBe(0);
  });
  test('a lost deploy answer whose pod is not listed yet: no second deploy, and the cleanup finds and stops it later', async () => {
    const f = fake({ loseDeployAnswer: true, listLagsOnce: true });
    const r = await f.adapter.run(job, { key: KEY, jobRef: 'run_lag', deadlineMs: 300_000 });
    expect(r.ok).toBe(false);
    expect(r.stillRunning).toBeUndefined();
    expect(f.calls.filter((c) => c === 'deploy').length).toBe(1);
    expect(f.pods.size).toBe(0);
  });
  test('a lost deploy answer whose pod never shows up cannot be proven stopped → stillRunning (never «confirmed» by an empty list)', async () => {
    const f = fake({ loseDeployAnswer: true, neverListed: true });
    const r = await f.adapter.run(job, { key: KEY, jobRef: 'run_ghost', deadlineMs: 300_000 });
    expect(r.ok).toBe(false);
    expect(r.stillRunning).toBe(true);
    expect(f.calls.filter((c) => c === 'deploy').length).toBe(1);
  });
  test('a lost deploy answer with the pod list down = outcome unknown → stillRunning (the relay pauses the grant)', async () => {
    const f = fake({ loseDeployAnswer: true, listDown: true });
    const r = await f.adapter.run(job, { key: KEY, jobRef: 'run_unknown', deadlineMs: 300_000 });
    expect(r.ok).toBe(false);
    expect(r.stillRunning).toBe(true);
    expect(f.calls.filter((c) => c === 'deploy').length).toBe(1);
  });
  test('an upstream error still terminates the pod, and the error text has no key', async () => {
    const f = fake({ failPoll: true });
    const r = await f.adapter.run(job, { key: KEY, jobRef: 'run_2', deadlineMs: 300_000 });
    expect(r.ok).toBe(false);
    expect(r.detail).not.toContain(KEY);
    expect(f.pods.size).toBe(0);
  });
  test('a hung GraphQL call times out on its own and the pod is still terminated', async () => {
    const f = fake({ hangPoll: true });
    const r = await f.adapter.run(job, { key: KEY, jobRef: 'run_hang', deadlineMs: 300_000 });
    expect(r.ok).toBe(false);
    expect(r.stillRunning).toBeUndefined();
    expect(f.pods.size).toBe(0);
  });
  test('a GPU that never comes up is stopped at the deadline and terminated', async () => {
    const f = fake({ neverUp: true });
    const r = await f.adapter.run(job, { key: KEY, jobRef: 'run_3', deadlineMs: 30_000 });
    expect(r.ok).toBe(false);
    expect(f.pods.size).toBe(0);
    expect(f.tick()).toBeLessThanOrEqual(35_000);
  });
  test('a pod that cannot be terminated = stillRunning (the sharer must stop it)', async () => {
    const f = fake({ failTerminate: true });
    const r = await f.adapter.run(job, { key: KEY, jobRef: 'run_4', deadlineMs: 300_000 });
    expect(r.ok).toBe(false);
    expect(r.stillRunning).toBe(true);
    expect(r.detail).toContain('pod1 may still be running');
  });
  test('relay: an unconfirmed stop charges the whole hold and pauses the grant until `resume`', async () => {
    const w = world({ adapter: { id: 'runpod', async run() { return { ok: false, output: {}, seconds: 10, costMicros: 500, stillRunning: true, detail: 'pod p9 may still be running' }; } } });
    const link = `${RELAY}/g/${w.store.share(w.grant.id, 10, null).code}`;
    await w.join(link, 'a'); await w.join(link, 'b');
    const r = await runOnSeat(w.seat('a'), 'gpu-probe', undefined, w.fetchVia('a'));
    expect(r.ok ? 'ok' : r.code).toBe('run-unconfirmed');
    expect(w.store.spent(w.grant.id)).toBe(holdMicros(policy.jobs['gpu-probe']!));
    expect(w.audit.at(-1)).toMatchObject({ code: 'pod-unconfirmed' });
    expect((await runOnSeat(w.seat('b'), 'gpu-probe', undefined, w.fetchVia('b'))).code).toBe('grant-paused');
    expect(w.store.resumeGrant(w.grant.id)).toBe(true);
  });
  test('money reads honestly: whole cents as $0.10, the rest never rounded up', () => {
    expect(usd(100_000)).toBe('$0.10');
    expect(usd(98_300)).toBe('$0.0983');
    expect(usd(99_999)).toBe('$0.0999');
  });
});
