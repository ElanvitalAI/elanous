// GRANT-MESHY-GLB-KEEP sim (COMPUTE-GRANT §9e) — a Meshy result outlives Meshy's signed link: after settle the relay copies the GLB
// to its own disk and the seat holder downloads it from the relay with the seat token. A fake Meshy API ⊕ a fake asset server whose
// signed link "expires" (403). No shadow mode: these scenes, then one live text → 3D run through the relay and a download after.
import { describe, expect, test } from 'bun:test';
import { chmodSync, existsSync, mkdtempSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readSeats, redeemCode, runOnSeat } from './client.js';
import { GrantFiles } from './files.js';
import { parseGrantPolicy } from './policy.js';
import { meshyAdapter } from './providers.js';
import { makeGrantRelay, type GrantAuditRow } from './relay.js';
import { GrantStore } from './store.js';

const KEY = 'msy_SIMKEY0123456789abcdefINSTRUCTORSECRET';
const SIG = `GLBSIG${'q'.repeat(300)}`; // 출처: 내부 문서 `COMPUTE-GRANT` §9e sim fixture
const RELAY = 'http://relay.test';
const policyWith = (files: Record<string, unknown> = {}) => parseGrantPolicy({
  relay: { redeem_per_peer_per_min: 50 }, // 출처: 내부 문서 `COMPUTE-GRANT` §9e sim fixture
  // 출처: 내부 문서 `COMPUTE-GRANT` §9e sim fixture — one preview task = $0.40
  jobs: { 'text-to-3d': { provider: 'meshy', image: 'meshy-7.5', max_seconds: 120, usd_per_run: 0.4, output_fields: ['taskId', 'modelUrl', 'thumbnailUrl', 'format'] } },
  files: { keep: { 'text-to-3d': 'modelUrl' }, ...files },
});
const glb = (bytes: number) => { const b = Buffer.alloc(bytes, 7); b.write('glTF', 0, 'latin1'); return b; };

function world(opts: { asset?: 'ok' | 'big' | 'hang' | 'notglb'; files?: Record<string, unknown> } = {}) {
  let clock = Date.parse('2027-01-04T01:00:00Z'); // 출처: 내부 문서 `COMPUTE-GRANT` §9e sim fixture
  const now = () => clock;
  const policy = policyWith(opts.files);
  const store = new GrantStore(':memory:', () => new Date(now()));
  const audit: GrantAuditRow[] = [];
  const wire: string[] = [];
  let expired = false;
  const body = opts.asset === 'notglb' ? Buffer.from('<html>denied</html>') : glb(opts.asset === 'big' ? 3 * 1024 * 1024 : 4096); // 출처: 내부 문서 `COMPUTE-GRANT` §9e sim fixture
  let n = 0;
  const tasks = new Map<string, number>();
  const fetch = async (url: string, init: RequestInit): Promise<Response> => {
    const u = new URL(url);
    if (u.host === 'assets.meshy.test') {
      // the signed asset link: valid until it "expires" (then CloudFront-style 403)
      if (expired || u.searchParams.get('Signature') !== SIG) return new Response('expired', { status: 403 }); // 출처: 내부 문서 `COMPUTE-GRANT` §9e sim fixture
      if (opts.asset === 'hang') return new Response(new ReadableStream({ start(c) { c.enqueue(glb(16)); init.signal?.addEventListener('abort', () => c.error(new Error('aborted'))); } })); // 출처: 내부 문서 `COMPUTE-GRANT` §9e sim fixture
      return new Response(body, { status: 200 }); // 출처: 내부 문서 `COMPUTE-GRANT` §9e sim fixture
    }
    if (init.method === 'POST' && u.pathname === '/openapi/v2/text-to-3d') {
      const id = `0193a1b2-task-${String(++n).padStart(4, '0')}`; // 출처: 내부 문서 `COMPUTE-GRANT` §9e sim fixture
      tasks.set(id, 0);
      return Response.json({ result: id }, { status: 202 }); // 출처: 내부 문서 `COMPUTE-GRANT` §9e sim fixture
    }
    const id = /^\/openapi\/v2\/text-to-3d\/(.+)$/.exec(u.pathname)?.[1] ?? '';
    const polls = (tasks.get(id) ?? 0) + 1;
    tasks.set(id, polls);
    if (polls < 2) return Response.json({ id, status: 'IN_PROGRESS' }); // 출처: 내부 문서 `COMPUTE-GRANT` §9e sim fixture
    const signed = `https://assets.meshy.test/${id}/model.glb?Expires=1799999999&Signature=${SIG}&Key-Pair-Id=K2ABCDEF`; // 출처: 내부 문서 `COMPUTE-GRANT` §9e sim fixture
    return Response.json({ id, status: 'SUCCEEDED', model_urls: { glb: signed }, thumbnail_url: `https://assets.meshy.test/${id}/preview.png` });
  };
  const root = mkdtempSync(join(tmpdir(), 'glb-keep-'));
  const files = new GrantFiles(store.db, join(root, 'compute-grant', 'files'), () => policy.files, { fetch, now });
  const adapter = meshyAdapter({ fetch, sleep: async (ms) => { clock += ms; }, now, pollMs: 5000, apiBase: 'https://api.meshy.test' }); // 출처: 내부 문서 `COMPUTE-GRANT` §9e sim fixture
  const relay = makeGrantRelay({ store, policy: () => policy, adapters: { meshy: adapter }, keyFor: async () => KEY, peer: () => 'p', record: (r) => audit.push(r), now, files });
  const fetchVia = async (url: string, init?: RequestInit) => { const res = await relay.handle(new Request(url, init)); wire.push(await res.clone().text()); return res; };
  // 출처: 내부 문서 `COMPUTE-GRANT` §9e sim fixture — $2 budget · $0.80 a seat · class day
  const grant = store.createGrant({ label: 'Class 3D credit', provider: 'meshy', secretRef: 'meshy-class', budgetMicros: 2_000_000, perSeatMicros: 800_000, expiresAt: '2027-01-04T14:59:59.000Z', allow: ['text-to-3d'], runsPerHour: 20, concurrent: 1 });
  const code = store.share(grant.id, 10, null).code; // 출처: 내부 문서 `COMPUTE-GRANT` §9e sim fixture
  const join_ = async (who: string) => {
    const seatsPath = join(root, who, 'seats.json');
    expect((await redeemCode(`${RELAY}/g/${code}`, { install: `install-${who}-0000`, name: who, seatsPath, fetch: fetchVia })).ok).toBe(true);
    return readSeats(seatsPath)[0]!; // 출처: 내부 문서 `COMPUTE-GRANT` §9e sim fixture
  };
  const run = (seat: ReturnType<typeof readSeats>[number]) => runOnSeat(seat, 'text-to-3d', { prompt: 'a small wooden chair' }, fetchVia);
  const download = (url: string, token: string | null) => fetchVia(url, token ? { headers: { authorization: `Bearer ${token}` } } : {});
  const ledgerDump = () => JSON.stringify([store.db.query('SELECT * FROM compute_grant_ledger').all(), store.db.query('SELECT * FROM compute_grant_files').all()]);
  return { store, audit, wire, grant, files, root, policy, join: join_, run, download, ledgerDump, expire: () => { expired = true; }, tick: (ms: number) => { clock += ms; } };
}

describe('GRANT-MESHY-GLB-KEEP — the GLB lives on the relay after Meshy\'s link expires', () => {
  test('policy: files defaults ⊕ clamps (one source = compute-grant.yaml)', () => {
    const d = parseGrantPolicy({}).files;
    expect(d).toMatchObject({ keep: {}, maxBytes: 64 * 1024 * 1024, timeoutMs: 120_000, retainDays: 30 }); // 출처: 내부 문서 `COMPUTE-GRANT` §9e sim fixture
    const c = parseGrantPolicy({ files: { max_mb: 99999, timeout_sec: 1, retain_days: 0, keep: { 'Bad Job': 'x', 'text-to-3d': 'modelUrl' } } }).files; // 출처: 내부 문서 `COMPUTE-GRANT` §9e sim fixture
    expect(c).toMatchObject({ keep: { 'text-to-3d': 'modelUrl' }, maxBytes: 1024 * 1024 * 1024, timeoutMs: 5000, retainDays: 1 }); // 출처: 내부 문서 `COMPUTE-GRANT` §9e sim fixture
  });

  test('settle → file copied (0700 dirs · 0600 file) → the same seat downloads after the signed link expires · another seat 403 · unknown 404', async () => {
    const w = world();
    const a = await w.join('a');
    const b = await w.join('b');
    const r = await w.run(a) as { ok: boolean; cost: string; output: Record<string, unknown> };
    expect(r).toMatchObject({ ok: true, cost: '$0.40' });
    const run = w.store.db.query<{ job_ref: string }, []>(`SELECT job_ref FROM compute_grant_ledger WHERE kind='settle'`).get()!.job_ref;
    expect(r.output).toMatchObject({ modelUrl: `${RELAY}/v1/grant/files/${run}`, fileUrl: `${RELAY}/v1/grant/files/${run}`, fileStatus: 'kept', format: 'glb' });
    const path = join(w.files.root, w.grant.id, a.seat, `${run}.glb`);
    expect(existsSync(path)).toBe(true);
    if (process.platform !== 'win32') {
      expect(statSync(path).mode & 0o777).toBe(0o600); // 출처: 내부 문서 `COMPUTE-GRANT` §9e sim fixture
      expect(statSync(join(w.files.root, w.grant.id, a.seat)).mode & 0o777).toBe(0o700); // 출처: 내부 문서 `COMPUTE-GRANT` §9e sim fixture
      expect(statSync(join(w.files.root, w.grant.id)).mode & 0o777).toBe(0o700); // 출처: 내부 문서 `COMPUTE-GRANT` §9e sim fixture
    }
    w.expire();
    w.tick(7 * 86_400_000); // 출처: 내부 문서 `COMPUTE-GRANT` §9e sim fixture — a week later, Meshy's link is dead
    const got = await w.download(String(r.output.fileUrl), a.token);
    expect(got.status).toBe(200); // 출처: 내부 문서 `COMPUTE-GRANT` §9e sim fixture
    expect(got.headers.get('content-type')).toBe('model/gltf-binary');
    const bytes = Buffer.from(await got.arrayBuffer());
    expect(bytes.equals(readFileSync(path))).toBe(true);
    expect(bytes.subarray(0, 4).toString('latin1')).toBe('glTF'); // 출처: 내부 문서 `COMPUTE-GRANT` §9e sim fixture
    expect((await w.download(String(r.output.fileUrl), b.token)).status).toBe(403); // 출처: 내부 문서 `COMPUTE-GRANT` §9e sim fixture
    expect((await w.download(String(r.output.fileUrl), null)).status).toBe(401); // 출처: 내부 문서 `COMPUTE-GRANT` §9e sim fixture
    expect((await w.download(`${RELAY}/v1/grant/files/run_000000000000`, a.token)).status).toBe(404); // 출처: 내부 문서 `COMPUTE-GRANT` §9e sim fixture
  });

  test('ledger ⊕ audit ⊕ response keep sha256 ⊕ size only — no signed link, no signature, no key anywhere', async () => {
    const w = world();
    const a = await w.join('a');
    expect((await w.run(a)).ok).toBe(true);
    const row = w.audit.find((x) => x.event === 'file')!;
    expect(row).toMatchObject({ event: 'file', outcome: 'ok', seat: a.seat });
    expect(row.detail).toMatch(/sha256:[0-9a-f]{64} bytes:4096$/); // 출처: 내부 문서 `COMPUTE-GRANT` §9e sim fixture
    const kept = w.store.db.query<{ sha256: string; bytes: number }, []>('SELECT sha256, bytes FROM compute_grant_files').get()!;
    expect(kept.bytes).toBe(4096); // 출처: 내부 문서 `COMPUTE-GRANT` §9e sim fixture
    expect(kept.sha256).toMatch(/^[0-9a-f]{64}$/); // 출처: 내부 문서 `COMPUTE-GRANT` §9e sim fixture
    for (const text of [...w.wire, JSON.stringify(w.audit), w.ledgerDump()]) {
      expect(text).not.toContain(SIG);
      expect(text).not.toContain('Signature=');
      expect(text).not.toContain('assets.meshy.test/0193a1b2-task-0001/model.glb');
      expect(text).not.toContain(KEY);
    }
  });

  test('oversize · a stalled download · not a GLB → the run stays ok and charged once, the file is unavailable, an audit row says why', async () => {
    for (const [asset, reason, files] of [['big', 'too-large', { max_mb: 1 }], ['hang', 'timeout', { timeout_sec: 5 }], ['notglb', 'not-glb', {}]] as const) { // 출처: 내부 문서 `COMPUTE-GRANT` §9e sim fixture
      const w = world({ asset, files });
      const a = await w.join('a');
      const r = await w.run(a) as { ok: boolean; cost: string; left: string; output: Record<string, unknown> };
      expect(r).toMatchObject({ ok: true, cost: '$0.40', left: '$0.40', output: { modelUrl: null, fileUrl: null, fileStatus: 'unavailable' } });
      expect(w.store.committed(w.grant.id)).toBe(400_000); // 출처: 내부 문서 `COMPUTE-GRANT` §9e sim fixture
      expect(w.audit.find((x) => x.event === 'file')).toMatchObject({ outcome: 'error', code: `file-unavailable:${reason}` });
      expect(w.audit.find((x) => x.event === 'run')).toMatchObject({ outcome: 'ok' });
      const run = w.store.db.query<{ job_ref: string }, []>(`SELECT job_ref FROM compute_grant_ledger WHERE kind='settle'`).get()!.job_ref;
      expect((await w.download(`${RELAY}/v1/grant/files/${run}`, a.token)).status).toBe(410); // 출처: 내부 문서 `COMPUTE-GRANT` §9e sim fixture
      const dir = join(w.files.root, w.grant.id, a.seat);
      expect(existsSync(dir) ? readdirSync(dir) : []).toEqual([]); // no half file left
      for (const text of [...w.wire, JSON.stringify(w.audit), w.ledgerDump()]) expect(text).not.toContain(SIG);
    }
  }, 30_000); // 출처: 내부 문서 `COMPUTE-GRANT` §9e sim fixture — the stalled scene waits out a 5 s download timeout

  test('retention sweep removes files past retain_days · the row stays (hash ⊕ size for the bill) · download → 410', async () => {
    const w = world({ files: { retain_days: 30 } }); // 출처: 내부 문서 `COMPUTE-GRANT` §9e sim fixture
    const a = await w.join('a');
    const r = await w.run(a) as { output: Record<string, unknown> };
    expect(w.files.sweep()).toBe(0); // 출처: 내부 문서 `COMPUTE-GRANT` §9e sim fixture
    w.tick(29 * 86_400_000); // 출처: 내부 문서 `COMPUTE-GRANT` §9e sim fixture
    expect(w.files.sweep()).toBe(0); // 출처: 내부 문서 `COMPUTE-GRANT` §9e sim fixture
    expect((await w.download(String(r.output.fileUrl), a.token)).status).toBe(200); // 출처: 내부 문서 `COMPUTE-GRANT` §9e sim fixture
    w.tick(2 * 86_400_000); // 출처: 내부 문서 `COMPUTE-GRANT` §9e sim fixture
    expect(w.files.sweep()).toBe(1); // 출처: 내부 문서 `COMPUTE-GRANT` §9e sim fixture
    expect(readdirSync(join(w.files.root, w.grant.id, a.seat))).toEqual([]);
    expect(w.store.db.query<{ status: string; bytes: number }, []>('SELECT status, bytes FROM compute_grant_files').get()).toEqual({ status: 'expired', bytes: 4096 }); // 출처: 내부 문서 `COMPUTE-GRANT` §9e sim fixture
    expect((await w.download(String(r.output.fileUrl), a.token)).status).toBe(410); // 출처: 내부 문서 `COMPUTE-GRANT` §9e sim fixture
  });

  test('the 5-minute tick sweeps once a day · a file that cannot be removed stays kept (retried, shown by stuck()) until it can', async () => {
    const w = world();
    const a = await w.join('a');
    expect((await w.run(a)).ok).toBe(true);
    const dir = join(w.files.root, w.grant.id, a.seat);
    w.tick(31 * 86_400_000); // 출처: 내부 문서 `COMPUTE-GRANT` §9e sim fixture
    w.store.db.exec('ALTER TABLE compute_grant_files RENAME TO compute_grant_files_away'); // a passing DB error
    expect(w.files.sweepIfDue()).toBe(0); // 출처: 내부 문서 `COMPUTE-GRANT` §9e sim fixture
    w.store.db.exec('ALTER TABLE compute_grant_files_away RENAME TO compute_grant_files');
    w.tick(300_000); // 출처: 내부 문서 `COMPUTE-GRANT` §9e sim fixture — the next 5-minute tick retries (not a day later)
    const unremovable = process.platform !== 'win32' && process.getuid?.() !== 0; // 출처: 내부 문서 `COMPUTE-GRANT` §9e sim fixture
    if (unremovable) {
      chmodSync(dir, 0o500); // 출처: 내부 문서 `COMPUTE-GRANT` §9e sim fixture — removal refused (EACCES)
      expect(w.files.sweepIfDue()).toBe(0); // 출처: 내부 문서 `COMPUTE-GRANT` §9e sim fixture
      expect(w.files.stuck().map((r) => r.reason)).toEqual(['sweep-failed:EACCES']);
      chmodSync(dir, 0o700); // 출처: 내부 문서 `COMPUTE-GRANT` §9e sim fixture
      expect(w.files.sweepIfDue()).toBe(0); // 출처: 내부 문서 `COMPUTE-GRANT` §9e sim fixture — not due again within the day
      w.tick(86_400_000); // 출처: 내부 문서 `COMPUTE-GRANT` §9e sim fixture
    }
    expect(w.files.sweepIfDue()).toBe(1); // 출처: 내부 문서 `COMPUTE-GRANT` §9e sim fixture
    expect(w.files.stuck()).toEqual([]);
    expect(readdirSync(dir)).toEqual([]);
    expect(w.files.sweepIfDue()).toBe(0); // 출처: 내부 문서 `COMPUTE-GRANT` §9e sim fixture
  });

  test('a copy the file ledger cannot record is removed and reported unavailable — never a link to nothing', async () => {
    const w = world();
    const a = await w.join('a');
    w.store.db.exec('DROP TABLE compute_grant_files');
    const r = await w.run(a) as { ok: boolean; cost: string; output: Record<string, unknown> };
    expect(r).toMatchObject({ ok: true, cost: '$0.40', output: { modelUrl: null, fileUrl: null, fileStatus: 'unavailable' } });
    const dir = join(w.files.root, w.grant.id, a.seat);
    expect(existsSync(dir) ? readdirSync(dir) : []).toEqual([]);
    expect(w.audit.find((x) => x.event === 'file')).toMatchObject({ outcome: 'error', code: 'file-unavailable:ledger' });
    expect((await w.download(`${RELAY}/v1/grant/files/run_000000000000`, a.token)).status).toBe(404); // 출처: 내부 문서 `COMPUTE-GRANT` §9e sim fixture
  });

  test('the link base is policy relay.public_base when set', async () => {
    const w = world();
    (w.policy.relay as { publicBase: string | null }).publicBase = 'https://class-relay.example';
    const r = await w.run(await w.join('a')) as { output: Record<string, unknown> };
    expect(String(r.output.fileUrl)).toMatch(/^https:\/\/class-relay\.example\/v1\/grant\/files\/run_/);
  });
});
