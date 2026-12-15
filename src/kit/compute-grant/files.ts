// kit/compute-grant — result files kept on the relay (GRANT-MESHY-GLB-KEEP · 대표 12-10). 🔗 내부 문서 `COMPUTE-GRANT` §9e
//
// A provider's result link is signed and expires (Meshy's GLB link lives for days, a class result must live for weeks). After a
// run settles, the relay copies the file once to its own disk and hands the seat holder a relay link instead:
//   GET /v1/grant/files/<run>   (Bearer seat token) → the file · another seat → 403 · unknown → 404 · gone → 410
// The provider link (and its signature) is used once, in memory, and is never written anywhere — the ledger row and the audit row
// keep sha256 ⊕ size only. A copy that fails (too large · too slow · not a GLB · provider refused) never fails or re-charges the
// run: the run's result still returns, the file is marked unavailable, and an audit row says why.
//
// 세 얼굴: 관측 = audit.jsonl `event: file` ⊕ `compute_grant_files` rows / 판단 근거 = policy `files` (which job field to keep ·
// size cap · timeout · retention) / 수복과 인계 = `sweep()` removes files past `retain_days` (serve start ⊕ daily).
import type { Database } from 'bun:sqlite';
import { createHash } from 'node:crypto';
import { chmodSync, closeSync, existsSync, mkdirSync, openSync, renameSync, statSync, unlinkSync, writeSync } from 'node:fs';
import { dirname, join } from 'node:path';

export interface GrantFilesPolicy {
  /** job id → the output field whose link is copied (e.g. text-to-3d → modelUrl) · a job not listed keeps nothing */
  keep: Record<string, string>;
  maxBytes: number;
  timeoutMs: number;
  retainDays: number;
}

const num = (v: unknown, d: number, min: number, max: number): number => (typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : d);

/** policy `files:` (graphs/policies/compute-grant.yaml) → clamped values. */
export function parseFilesPolicy(raw: unknown): GrantFilesPolicy {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const keep: Record<string, string> = {};
  for (const [job, field] of Object.entries((r.keep && typeof r.keep === 'object' ? r.keep : {}) as Record<string, unknown>)) {
    if (/^[a-z0-9][a-z0-9-]{0,47}$/.test(job) && typeof field === 'string' && /^[A-Za-z][A-Za-z0-9_]{0,47}$/.test(field)) keep[job] = field;
  }
  return {
    keep,
    maxBytes: Math.round(num(r.max_mb, 64, 1, 1024) * 1024 * 1024),
    timeoutMs: Math.round(num(r.timeout_sec, 120, 5, 900) * 1000),
    retainDays: num(r.retain_days, 30, 1, 365),
  };
}

export interface FileRow { run: string; grant_id: string; seat_id: string; job: string; status: 'kept' | 'unavailable' | 'expired'; reason: string | null; sha256: string | null; bytes: number | null; ext: string; created_at: string }
type Fetch = (url: string, init: RequestInit) => Promise<Response>;
type AuditFn = (row: { event: 'file'; grant: string; seat: string; job: string; outcome: 'ok' | 'error'; code?: string; detail?: string }) => void;

const ID = /^[a-z]+_[A-Za-z0-9]{6,32}$/;

export class GrantFiles {
  private readonly fetch: Fetch;
  private readonly now: () => number;
  constructor(private readonly db: Database, readonly root: string, private readonly policy: () => GrantFilesPolicy, deps: { fetch?: Fetch; now?: () => number } = {}) {
    this.fetch = deps.fetch ?? ((u, i) => fetch(u, i));
    this.now = deps.now ?? Date.now;
    this.db.exec(`CREATE TABLE IF NOT EXISTS compute_grant_files (
      run TEXT PRIMARY KEY, grant_id TEXT NOT NULL, seat_id TEXT NOT NULL, job TEXT NOT NULL, status TEXT NOT NULL, reason TEXT,
      sha256 TEXT, bytes INTEGER, ext TEXT NOT NULL, created_at TEXT NOT NULL)`);
  }

  pathOf(row: Pick<FileRow, 'grant_id' | 'seat_id' | 'run' | 'ext'>): string { return join(this.root, row.grant_id, row.seat_id, `${row.run}.${row.ext}`); }
  row(run: string): FileRow | null { try { return this.db.query<FileRow, [string]>('SELECT * FROM compute_grant_files WHERE run = ?').get(run) ?? null; } catch { return null; } }

  /** After a settled ok run: copy the job's declared link to disk. Returns the output fields that replace the provider link
   *  (`<field>` = the relay link or null · `fileUrl` · `fileStatus`) — {} when this job keeps nothing. Never throws. */
  async keep(a: { grant: string; seat: string; run: string; job: string; output: Record<string, unknown>; base: string }, audit: AuditFn): Promise<Record<string, string | null>> {
    const field = this.policy().keep[a.job];
    if (!field) return {};
    const link = `${a.base.replace(/\/+$/, '')}/v1/grant/files/${a.run}`;
    const source = a.output[field];
    const fmt = typeof a.output.format === 'string' && /^[a-z0-9]{2,5}$/.test(a.output.format) ? a.output.format : 'bin';
    let res: { ok: true; sha256: string; bytes: number } | { ok: false; reason: string };
    if (![a.grant, a.seat, a.run].every((x) => ID.test(x))) res = { ok: false, reason: 'bad-id' };
    else if (source instanceof Uint8Array) res = await this.copy(source, this.pathOf({ grant_id: a.grant, seat_id: a.seat, run: a.run, ext: fmt }), fmt);
    else if (typeof source !== 'string' || !/^https:\/\//.test(source)) res = { ok: false, reason: 'no-link' };
    else res = await this.copy(source, this.pathOf({ grant_id: a.grant, seat_id: a.seat, run: a.run, ext: fmt }), fmt);
    const write = (r: typeof res) => this.db.query('INSERT OR REPLACE INTO compute_grant_files VALUES (?,?,?,?,?,?,?,?,?,?)').run(a.run, a.grant, a.seat, a.job,
      r.ok ? 'kept' : 'unavailable', r.ok ? null : r.reason, r.ok ? r.sha256 : null, r.ok ? r.bytes : null, fmt, new Date(this.now()).toISOString());
    try { write(res); } catch {
      // a link is only handed out for a file the ledger knows: no row → the copy is removed and the file is unavailable
      if (res.ok) { try { unlinkSync(this.pathOf({ grant_id: a.grant, seat_id: a.seat, run: a.run, ext: fmt })); } catch { /* gone */ } }
      res = { ok: false, reason: 'ledger' };
      try { write(res); } catch { /* the run's answer never waits on the file ledger */ }
    }
    const ok = res.ok;
    try {
      audit(res.ok ? { event: 'file', grant: a.grant, seat: a.seat, job: a.job, outcome: 'ok', detail: `${a.run} sha256:${res.sha256} bytes:${res.bytes}` }
        : { event: 'file', grant: a.grant, seat: a.seat, job: a.job, outcome: 'error', code: `file-unavailable:${res.reason}`, detail: a.run });
    } catch { /* audit never blocks */ }
    return ok ? { [field]: link, fileUrl: link, fileStatus: 'kept' } : { [field]: null, fileUrl: null, fileStatus: 'unavailable' };
  }

  /** One streamed download into `<dest>.part` (0600, dirs 0700) → rename. Size cap counted on the stream, not the header. */
  private async copy(source: string | Uint8Array, dest: string, fmt: string): Promise<{ ok: true; sha256: string; bytes: number } | { ok: false; reason: string }> {
    const { maxBytes, timeoutMs } = this.policy();
    const part = `${dest}.part`;
    let fd: number | null = null;
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), timeoutMs);
    try {
      const dir = dirname(dest);
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      for (let d = dir; d.length > this.root.length; d = dirname(d)) { try { chmodSync(d, 0o700); } catch { /* best effort */ } }
      let r: Response;
      try { r = typeof source === 'string'
        ? await this.fetch(source, { signal: ac.signal, redirect: 'follow' })
        : new Response(new Blob([source as Uint8Array<ArrayBuffer>]).stream()); } catch { return { ok: false, reason: ac.signal.aborted ? 'timeout' : 'unreachable' }; }
      if (r.status !== 200 || !r.body) { await r.body?.cancel().catch(() => {}); return { ok: false, reason: `http-${r.status}` }; }
      if (Number(r.headers.get('content-length') ?? 0) > maxBytes) { await r.body.cancel().catch(() => {}); return { ok: false, reason: 'too-large' }; }
      fd = openSync(part, 'w', 0o600);
      const hash = createHash('sha256');
      let bytes = 0;
      let head = Buffer.alloc(0);
      const reader = r.body.getReader();
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          bytes += value.byteLength;
          if (bytes > maxBytes) { await reader.cancel().catch(() => {}); return { ok: false, reason: 'too-large' }; }
          if (head.length < 4) head = Buffer.concat([head, Buffer.from(value.subarray(0, 4))]);
          hash.update(value);
          writeSync(fd, value);
        }
      } catch { return { ok: false, reason: ac.signal.aborted ? 'timeout' : 'read-failed' }; }
      if (bytes === 0) return { ok: false, reason: 'empty' };
      if (fmt === 'glb' && head.subarray(0, 4).toString('latin1') !== 'glTF') return { ok: false, reason: 'not-glb' };
      closeSync(fd); fd = null;
      renameSync(part, dest);
      return { ok: true, sha256: hash.digest('hex'), bytes };
    } catch {
      return { ok: false, reason: ac.signal.aborted ? 'timeout' : 'disk' };
    } finally {
      clearTimeout(timer);
      if (fd !== null) { try { closeSync(fd); } catch { /* closed */ } }
      if (existsSync(part)) { try { unlinkSync(part); } catch { /* gone */ } }
    }
  }

  /** `GET /v1/grant/files/<run>` for the seat `seatId` (null = no valid token). */
  serve(run: string, seatId: string | null): Response {
    const deny = (status: number, code: string, message: string) => new Response(JSON.stringify({ error: { code, message } }), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
    if (!seatId) return deny(401, 'unknown-seat', 'This device has no seat on this credit.');
    const row = ID.test(run) ? this.row(run) : null;
    if (!row) return deny(404, 'not-found', 'No such file.');
    if (row.seat_id !== seatId) return deny(403, 'not-your-file', 'This file belongs to another seat.');
    const path = this.pathOf(row);
    if (row.status !== 'kept' || !existsSync(path)) return deny(410, 'file-unavailable', row.status === 'expired' ? 'This file was kept for its retention period and is gone.' : 'This file could not be kept.');
    const size = statSync(path).size;
    return new Response(Bun.file(path).stream(), { status: 200, headers: {
      'content-type': row.ext === 'glb' ? 'model/gltf-binary' : 'application/octet-stream', 'content-length': String(size),
      'content-disposition': `attachment; filename="${row.run}.${row.ext}"`, 'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff' } });
  }

  private lastSweep = 0;
  /** `sweep()` at most once a day (called from the relay's 5-minute tick) · never throws. */
  sweepIfDue(): number {
    if (this.now() - this.lastSweep < 86_400_000) return 0;
    try { return this.sweep(); } catch { return 0; }
  }

  /** Remove files older than `retain_days` (rows stay as `expired` · hash ⊕ size kept for the bill). Returns how many. A file
   *  that cannot be removed (permissions) stays `kept` with its reason, so the next sweep tries again and `stuck()` shows it. */
  sweep(): number {
    const cutoff = new Date(this.now() - this.policy().retainDays * 86_400_000).toISOString();
    const old = this.db.query<FileRow, [string]>(`SELECT * FROM compute_grant_files WHERE status = 'kept' AND created_at < ?`).all(cutoff);
    let removed = 0;
    for (const row of old) {
      try { unlinkSync(this.pathOf(row)); } catch (e) {
        if ((e as NodeJS.ErrnoException)?.code !== 'ENOENT') {
          this.db.query(`UPDATE compute_grant_files SET reason = ? WHERE run = ?`).run(`sweep-failed:${(e as NodeJS.ErrnoException)?.code ?? 'error'}`, row.run);
          continue;
        }
      }
      this.db.query(`UPDATE compute_grant_files SET status = 'expired', reason = NULL WHERE run = ?`).run(row.run);
      removed++;
    }
    this.lastSweep = this.now(); // only a sweep that ran through counts — a DB error is retried on the next 5-minute tick
    return removed;
  }

  /** Files past retention that a sweep could not remove (observation for `eln grant serve` · audit). */
  stuck(): FileRow[] { return this.db.query<FileRow, []>(`SELECT * FROM compute_grant_files WHERE status = 'kept' AND reason LIKE 'sweep-failed:%'`).all(); }
}
