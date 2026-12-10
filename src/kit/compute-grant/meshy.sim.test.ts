// GRANT-PROVIDER-MESHY sim (COMPUTE-GRANT §9e) — the first media provider through the relay: a fake Meshy API, an instructor's
// key that never leaves the relay, a per-seat share counted in runs, revoke, and the refused / lost / echoing paths.
// No shadow mode: these scenes, then one live text → 3D call through the relay.
import { describe, expect, test } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readSeats, redeemCode, runOnSeat, seatBadge } from './client.js';
import { holdMicros, parseGrantPolicy } from './policy.js';
import { meshyAdapter } from './providers.js';
import { makeGrantRelay, type GrantAuditRow } from './relay.js';
import { GrantStore } from './store.js';

const KEY = 'msy_SIMKEY0123456789abcdefINSTRUCTORSECRET';
const RELAY = 'http://relay.test';
const policy = parseGrantPolicy({
  relay: { redeem_per_peer_per_min: 50 },
  // 출처: 내부 문서 `COMPUTE-GRANT` §9e sim fixture — one preview task = $0.40 (20 credits × $0.02)
  jobs: { 'text-to-3d': { provider: 'meshy', image: 'meshy-7.5', max_seconds: 120, usd_per_run: 0.4, output_fields: ['taskId', 'modelUrl', 'thumbnailUrl', 'format', 'apiKey'] } },
});

function fakeMeshy(opts: { create?: 'ok' | 'refuse' | 'lost' | 'echo'; finish?: 'SUCCEEDED' | 'FAILED' | 'never'; busyOnce?: boolean } = {}) {
  let busy = !!opts.busyOnce;
  let running = 0; let peak = 0;
  const tasks = new Map<string, { prompt: string; polls: number }>();
  const auths = new Set<string>();
  let n = 0;
  const fetch = async (url: string, init: RequestInit): Promise<Response> => {
    auths.add(new Headers(init.headers).get('authorization') ?? '');
    const u = new URL(url);
    if (init.method === 'POST' && u.pathname === '/openapi/v2/text-to-3d') {
      if (opts.create === 'refuse') return Response.json({ message: 'Insufficient credits' }, { status: 402 });
      if (opts.create === 'lost') throw new Error('socket hang up');
      if (busy) { busy = false; return Response.json({ message: 'NoMorePendingTasks' }, { status: 429 }); }
      if (opts.create === 'echo') return new Response(`bad gateway for Bearer ${KEY} (${KEY.slice(4, 30)})`, { status: 502 });
      const id = `0193a1b2-task-${String(++n).padStart(4, '0')}`;
      tasks.set(id, { prompt: JSON.parse(String(init.body)).prompt, polls: 0 });
      running++; peak = Math.max(peak, running);
      return Response.json({ result: id }, { status: 202 });
    }
    const m = /^\/openapi\/v2\/text-to-3d\/(.+)$/.exec(u.pathname);
    const t = m ? tasks.get(m[1]!) : undefined;
    if (!t) return Response.json({ message: 'not found' }, { status: 404 });
    t.polls++;
    if (opts.finish === 'never' || t.polls < 2) return Response.json({ id: m![1], status: 'IN_PROGRESS', progress: 40 });
    if (opts.finish === 'FAILED') return Response.json({ id: m![1], status: 'FAILED', task_error: { message: `server error near ${KEY}` } });
    running--;
    const signed = `https://assets.meshy.test/${m![1]}/model.glb?Expires=1799999999&Signature=${'s'.repeat(700)}&Key-Pair-Id=K2ABCDEF`;
    return Response.json({ id: m![1], status: 'SUCCEEDED', progress: 100, model_urls: { glb: signed, fbx: 'x' }, thumbnail_url: `https://assets.meshy.test/${m![1]}/preview.png`, api_key: KEY });
  };
  return { fetch, tasks, auths, peak: () => peak };
}

function world(meshy = fakeMeshy(), perSeat = 800_000, maxConcurrent = 8) {
  let clock = Date.parse('2027-01-04T01:00:00Z');
  const now = () => clock;
  const store = new GrantStore(':memory:', () => new Date(now()));
  const audit: GrantAuditRow[] = [];
  const adapter = meshyAdapter({ fetch: meshy.fetch, sleep: async (ms) => { clock += ms; }, now, pollMs: 5000, apiBase: 'https://api.meshy.test', maxConcurrent });
  const relay = makeGrantRelay({ store, policy: () => policy, adapters: { meshy: adapter }, keyFor: async () => KEY, peer: () => 'p', record: (r) => audit.push(r), now });
  const wire: string[] = [];
  const fetchVia = async (url: string, init?: RequestInit) => { const res = await relay.handle(new Request(url, init)); wire.push(await res.clone().text()); return res; };
  const grant = store.createGrant({ label: 'Class 3D credit', provider: 'meshy', secretRef: 'meshy-class', budgetMicros: 2_000_000, perSeatMicros: perSeat, expiresAt: '2027-01-04T14:59:59.000Z', allow: ['text-to-3d'], runsPerHour: 20, concurrent: 1 });
  const code = store.share(grant.id, 10, null).code;
  const dir = mkdtempSync(join(tmpdir(), 'meshy-sim-'));
  const seatsPath = (who: string) => join(dir, who, 'seats.json');
  const join_ = async (who: string) => {
    const r = await redeemCode(`${RELAY}/g/${code}`, { install: `install-${who}-0000`, name: who, seatsPath: seatsPath(who), fetch: fetchVia });
    expect(r.ok).toBe(true);
    return readSeats(seatsPath(who))[0]!;
  };
  const run = (seat: ReturnType<typeof readSeats>[number], prompt: unknown = 'a small wooden chair') => runOnSeat(seat, 'text-to-3d', { prompt }, fetchVia);
  const leaked = () => [...wire, JSON.stringify(audit)].some((t) => t.includes(KEY) || t.includes(KEY.slice(4, 30)));
  return { store, audit, wire, grant, join: join_, run, leaked, meshy, fetchVia, tick: (ms: number) => { clock += ms; } };
}

describe('GRANT-PROVIDER-MESHY — text → 3D through the relay, the key stays with the instructor', () => {
  test('a per-task price is the hold and the settle ($0.40 · not seconds × rate)', () => {
    expect(holdMicros(policy.jobs['text-to-3d']!)).toBe(400_000);
  });

  test('redeem → one text → 3D run → model link back · the seat pays one task · the key is never on the wire', async () => {
    const w = world();
    const seat = await w.join('a');
    expect(JSON.stringify(seat)).not.toContain('msy_');
    const r = await w.run(seat);
    expect(r).toMatchObject({ ok: true, cost: '$0.40', left: '$0.40' });
    const out = (r as { output: Record<string, unknown> }).output;
    expect(String(out.modelUrl)).toMatch(/^https:\/\/assets\.meshy\.test\/.+model\.glb\?Expires=/);
    expect(String(out.modelUrl).length).toBeGreaterThan(700); // a signed link comes back whole, not cut at 500
    expect(out).toMatchObject({ format: 'glb' });
    expect(out.apiKey).toBeUndefined(); // a key-shaped field is dropped even when the policy lists it
    expect([...w.meshy.auths]).toEqual([`Bearer ${KEY}`]); // the key went to Meshy only
    expect(w.leaked()).toBe(false);
    expect(await seatBadge(seat, w.fetchVia)).toMatchObject({ ok: true, badge: { left: '$0.40' } });
  });

  test('per-seat share in tasks: $0.80 = two runs · the third is refused before Meshy is called · another seat still runs', async () => {
    const w = world();
    const a = await w.join('a');
    const b = await w.join('b');
    expect((await w.run(a)).ok).toBe(true);
    expect((await w.run(a)).ok).toBe(true);
    const before = w.meshy.tasks.size;
    expect(await w.run(a)).toMatchObject({ ok: false, code: 'seat-cap-reached' });
    expect(w.meshy.tasks.size).toBe(before);
    expect((await w.run(b)).ok).toBe(true);
    // grant budget $2.00: a+a+b = $1.20 committed · usage per seat is the instructor's bill basis
    expect(w.store.committed(w.grant.id)).toBe(1_200_000);
  });

  test('revoke (session end) → the next run is refused at the relay · no task is created', async () => {
    const w = world();
    const a = await w.join('a');
    expect((await w.run(a)).ok).toBe(true);
    w.store.revokeGrant(w.grant.id);
    const before = w.meshy.tasks.size;
    expect(await w.run(a)).toMatchObject({ ok: false, code: 'grant-revoked' });
    expect(w.meshy.tasks.size).toBe(before);
  });

  test('a bad prompt costs nothing · a refused create costs nothing · a lost create counts the price · an echoed key is masked', async () => {
    const empty = world();
    const a = await empty.join('a');
    expect(await empty.run(a, '')).toMatchObject({ ok: false, code: 'run-failed' });
    expect(await empty.run(a, 'x'.repeat(601))).toMatchObject({ ok: false, code: 'run-failed' });
    expect(empty.store.committed(empty.grant.id)).toBe(0);

    const refused = world(fakeMeshy({ create: 'refuse' }));
    const r1 = await refused.run(await refused.join('a'));
    expect(r1).toMatchObject({ ok: false, code: 'run-failed', left: '$0.80' });
    expect(refused.store.committed(refused.grant.id)).toBe(0);

    const lost = world(fakeMeshy({ create: 'lost' }));
    expect(await lost.run(await lost.join('a'))).toMatchObject({ ok: false, left: '$0.40' });

    const echo = world(fakeMeshy({ create: 'echo' }));
    await echo.run(await echo.join('a'));
    const failed = world(fakeMeshy({ finish: 'FAILED' }));
    await failed.run(await failed.join('a'));
    for (const x of [refused, lost, echo, failed]) expect(x.leaked()).toBe(false);
  });

  test('a task that does not finish before the deadline ends the run (charged — Meshy already took the task) · nothing is left polling', async () => {
    const w = world(fakeMeshy({ finish: 'never' }));
    const r = await w.run(await w.join('a'));
    expect(r).toMatchObject({ ok: false, code: 'run-failed', left: '$0.40' });
    expect(w.audit.at(-1)).toMatchObject({ event: 'run', outcome: 'error' });
  });

  test('a full class queues at the relay (never more open tasks than the cap) · Meshy\'s 429 = nothing created → asked again, charged once', async () => {
    const w = world(fakeMeshy(), 800_000, 1);
    const seats = await Promise.all(['a', 'b', 'c'].map((x) => w.join(x)));
    const runs = await Promise.all(seats.map((s) => w.run(s)));
    expect(runs.every((r) => r.ok)).toBe(true);
    expect(w.meshy.peak()).toBe(1);

    const busy = world(fakeMeshy({ busyOnce: true }));
    expect(await busy.run(await busy.join('a'))).toMatchObject({ ok: true, cost: '$0.40', left: '$0.40' });
    expect(busy.meshy.tasks.size).toBe(1);
  });

  test('review r1: a run whose deadline passes (or that is stopped) while it waits in the class queue never creates a task and is not charged', async () => {
    let clock = Date.parse('2027-01-04T01:00:00Z'); // 출처: 내부 문서 `COMPUTE-GRANT` §9i sim fixture
    const meshy = fakeMeshy();
    const adapter = meshyAdapter({ fetch: meshy.fetch, sleep: async (ms) => { clock += ms; }, now: () => clock, pollMs: 5000, apiBase: 'https://api.meshy.test', maxConcurrent: 1 }); // 출처: 내부 문서 `COMPUTE-GRANT` §9i sim fixture
    const job = policy.jobs['text-to-3d']!;
    const ctx = (jobRef: string, deadlineMs: number, signal?: AbortSignal) => ({ key: KEY, jobRef, deadlineMs, signal, input: { prompt: 'a small wooden chair' } });
    const stop = new AbortController();
    const a = adapter.run(job, ctx('a', clock + 60_000)); // 출처: 내부 문서 `COMPUTE-GRANT` §9i sim fixture
    const late = adapter.run(job, ctx('late', clock + 1)); // 출처: 내부 문서 `COMPUTE-GRANT` §9i sim fixture
    const stopped = adapter.run(job, ctx('stopped', clock + 600_000, stop.signal)); // 출처: 내부 문서 `COMPUTE-GRANT` §9i sim fixture
    stop.abort();
    const [ra, rl, rs] = await Promise.all([a, late, stopped]);
    expect(ra.ok).toBe(true);
    expect(rl).toMatchObject({ ok: false, costMicros: 0 }); // 출처: 내부 문서 `COMPUTE-GRANT` §9i sim fixture
    expect(rs).toMatchObject({ ok: false, costMicros: 0 }); // 출처: 내부 문서 `COMPUTE-GRANT` §9i sim fixture
    expect(meshy.tasks.size).toBe(1); // 출처: 내부 문서 `COMPUTE-GRANT` §9i sim fixture
    // the queue still moves for the next run
    expect((await adapter.run(job, ctx('next', clock + 60_000))).ok).toBe(true); // 출처: 내부 문서 `COMPUTE-GRANT` §9i sim fixture
  });
});
