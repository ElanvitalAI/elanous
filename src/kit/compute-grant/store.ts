// kit/compute-grant — the grant ledger (SQLite on the sharer's machine). 🔗 내부 문서 `COMPUTE-GRANT` §3
//
// Tables: grants · share codes (seat tickets) · seats (one per redeeming install) · money ledger (hold → settle ⊕ release,
// append-only, idempotent on (grant, job_ref, kind)) · nothing else. The provider key is never a column — only the
// `eln secret` id it is read from at run time on this machine. Amounts are integer micro-USD.
//
// 세 얼굴: 관측 = `eln grant usage` (this store) ⊕ audit.jsonl / 판단 근거 = `admitRun` (one transaction: check + hold) /
// 수복과 인계 = `revoke*` (refuses at once) · `settle` releases what a run did not use · open holds older than the job deadline
// are closed at the full hold by `sweepStaleHolds`, which also pauses the grant (a relay that died mid-run may have left a GPU billing).
import { Database } from 'bun:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { newId, newSeatToken, newShareCode, sha256 } from './policy.js';

interface RecoveryRow {
  entry_id: string; job: string; job_ref: string; created_at: string;
  recover_state: 'open' | 'polling' | 'failed' | 'recovered';
  recover_attempts: number; recover_until: number | null; recover_output: string | null;
}

export type GrantStatus = 'active' | 'paused' | 'revoked';
export interface GrantRow {
  id: string; label: string; provider: string; secret_ref: string;
  budget_micros: number; per_seat_micros: number; expires_at: string; allow_json: string;
  runs_per_hour: number; concurrent: number; status: GrantStatus; created_at: string; revoked_at: string | null; valid_from?: string | null; key_prefix?: string | null; workspace?: string | null;
  /** CLASS-MODEL-LUNA-TERRA — the class model the instructor picked (a model id from the policy's choices) · null = the policy default */
  model?: string | null;
}
export interface CodeRow { code: string; grant_id: string; seats: number; expires_at: string | null; created_at: string; revoked_at: string | null }
export interface SeatRow { id: string; grant_id: string; code: string; install_hash: string; name: string; token_sha256: string; redeemed_at: string; revoked_at: string | null; redeem_key_sha256: string | null; released_at?: string | null; withdrawn_at?: string | null; first_used_at?: string | null }

export type RefusalCode =
  | 'unknown-code' | 'code-revoked' | 'code-expired' | 'seats-full' | 'already-redeemed'
  | 'unknown-seat' | 'seat-revoked' | 'grant-revoked' | 'grant-expired' | 'grant-paused'
  | 'job-not-allowed' | 'job-not-ready' | 'budget-exhausted' | 'seat-cap-reached' | 'rate-limited' | 'busy' | 'not-yet-open';

export interface DesktopReport { version: string; platform: 'win32' | 'darwin'; update_outcome: string }
export interface DesktopSeen extends DesktopReport { grant: string; seat: string; name: string; seen_at: string }

export class GrantStore {
  readonly db: Database;
  constructor(path: string, private readonly now: () => Date = () => new Date()) {
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    this.db = new Database(path, { create: true });
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;');
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS org_code_grants(grant_id TEXT PRIMARY KEY, org TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS org_code_assignments(batch TEXT NOT NULL, member TEXT NOT NULL, code TEXT PRIMARY KEY,
        grant_id TEXT NOT NULL, applied INTEGER NOT NULL DEFAULT 0, UNIQUE(grant_id, member));
      CREATE TABLE IF NOT EXISTS spot_brain_holds(seat TEXT, at INTEGER, tokens INTEGER, active_until INTEGER);
      CREATE TABLE IF NOT EXISTS spot_brain_children(job TEXT PRIMARY KEY, lease TEXT, hash TEXT UNIQUE, parent TEXT);
      CREATE TABLE IF NOT EXISTS spot_nonces(hash TEXT PRIMARY KEY, expires INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS expected_cells(instance TEXT PRIMARY KEY, launch TEXT NOT NULL, created INTEGER NOT NULL,
        lease INTEGER NOT NULL, token_sha256 TEXT UNIQUE, document TEXT, expires INTEGER, heartbeat INTEGER, notice TEXT, load REAL);
      CREATE TABLE IF NOT EXISTS compute_grants (
        id TEXT PRIMARY KEY, label TEXT NOT NULL, provider TEXT NOT NULL, secret_ref TEXT NOT NULL,
        budget_micros INTEGER NOT NULL, per_seat_micros INTEGER NOT NULL, expires_at TEXT NOT NULL, allow_json TEXT NOT NULL,
        runs_per_hour INTEGER NOT NULL, concurrent INTEGER NOT NULL, status TEXT NOT NULL, created_at TEXT NOT NULL, revoked_at TEXT);
      CREATE TABLE IF NOT EXISTS compute_grant_codes (
        code TEXT PRIMARY KEY, grant_id TEXT NOT NULL, seats INTEGER NOT NULL, expires_at TEXT, created_at TEXT NOT NULL, revoked_at TEXT);
      CREATE TABLE IF NOT EXISTS compute_grant_seats (
        id TEXT PRIMARY KEY, grant_id TEXT NOT NULL, code TEXT NOT NULL, install_hash TEXT NOT NULL, name TEXT NOT NULL,
        token_sha256 TEXT NOT NULL UNIQUE, redeemed_at TEXT NOT NULL, revoked_at TEXT, UNIQUE (grant_id, install_hash));
      CREATE TABLE IF NOT EXISTS compute_grant_desktop_seen (
        "grant" TEXT NOT NULL, seat TEXT NOT NULL, version TEXT NOT NULL, platform TEXT NOT NULL,
        update_outcome TEXT NOT NULL, seen_at TEXT NOT NULL, PRIMARY KEY ("grant", seat));
      CREATE TABLE IF NOT EXISTS compute_grant_limit_changes (
        id TEXT PRIMARY KEY, grant_id TEXT NOT NULL, created_at TEXT NOT NULL,
        old_per_seat INTEGER NOT NULL, old_budget INTEGER NOT NULL, new_per_seat INTEGER NOT NULL, new_budget INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS compute_grant_ledger (
        entry_id TEXT PRIMARY KEY, grant_id TEXT NOT NULL, seat_id TEXT NOT NULL, job_ref TEXT NOT NULL, job TEXT NOT NULL,
        kind TEXT NOT NULL CHECK (kind IN ('hold','settle','release')), delta_micros INTEGER NOT NULL, seconds REAL,
        created_at TEXT NOT NULL, UNIQUE (grant_id, job_ref, kind));
      CREATE INDEX IF NOT EXISTS compute_grant_ledger_seat ON compute_grant_ledger (seat_id, created_at);
      -- kind: app (DESKTOP-APPS-FIND-RUN PR2) — the same code door shares an app: code → its manifest (no key, no money).
      CREATE TABLE IF NOT EXISTS shared_apps (
        code TEXT PRIMARY KEY, app_id TEXT NOT NULL, label TEXT NOT NULL, manifest_json TEXT NOT NULL,
        seats INTEGER, expires_at TEXT, created_at TEXT NOT NULL, revoked_at TEXT);
      CREATE TABLE IF NOT EXISTS shared_app_redeems (
        code TEXT NOT NULL, install_hash TEXT NOT NULL, name TEXT NOT NULL, redeemed_at TEXT NOT NULL, PRIMARY KEY (code, install_hash));
    `);
    // class code v1 (대표 12-08 17:3x) — one official provider key per seat (OpenRouter). Only the provider's key id (`provider_hash`)
    // and the sha256 of the key are kept; the key itself goes to the seat holder once and nowhere else.
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS compute_grant_keys (
        id TEXT PRIMARY KEY, grant_id TEXT NOT NULL, seat_id TEXT NOT NULL, name TEXT NOT NULL, provider_hash TEXT,
        key_sha256 TEXT, limit_micros INTEGER NOT NULL, expires_at TEXT NOT NULL, created_at TEXT NOT NULL,
        usage_micros INTEGER NOT NULL DEFAULT 0, usage_at TEXT, disabled_at TEXT, final_usage_micros INTEGER,
        waiting_until TEXT, seq INTEGER NOT NULL DEFAULT 0, UNIQUE (grant_id, name));
      CREATE INDEX IF NOT EXISTS compute_grant_keys_seat ON compute_grant_keys (grant_id, seat_id);
    `);
    // class code — a grant may open later than it is made (`--valid-from`): no key works before it
    try { this.db.exec('ALTER TABLE compute_grants ADD COLUMN valid_from TEXT'); } catch { /* already there */ }
    try { this.db.exec('ALTER TABLE compute_grants ADD COLUMN key_prefix TEXT'); } catch { /* already there */ }
    try { this.db.exec('ALTER TABLE compute_grants ADD COLUMN workspace TEXT'); } catch { /* already there */ }
    try { this.db.exec('ALTER TABLE compute_grants ADD COLUMN model TEXT'); } catch { /* already there */ }
    // a seat its holder gave back (a paid account of their own) frees its place on the code
    try { this.db.exec('ALTER TABLE compute_grant_seats ADD COLUMN released_at TEXT'); } catch { /* already there */ }
    // ONE-PC-CODE-COMES-BACK: a seat the sharer withdrew never comes back, even when its device also gives it back afterwards.
    // Seats already stopped and not given back count as withdrawn: who stopped them was not kept before.
    this.db.transaction(() => {
      const seats = this.db.query<{ name: string }, []>('PRAGMA table_info(compute_grant_seats)').all();
      if (seats.some(c => c.name === 'withdrawn_at')) return;
      this.db.exec('ALTER TABLE compute_grant_seats ADD COLUMN withdrawn_at TEXT');
      this.db.exec('UPDATE compute_grant_seats SET withdrawn_at = revoked_at WHERE revoked_at IS NOT NULL AND released_at IS NULL');
    }).immediate();
    // the redeemer's retry key (sha256) — a lost redeem answer can be asked again by the same device, never by another
    try { this.db.exec('ALTER TABLE compute_grant_seats ADD COLUMN redeem_key_sha256 TEXT'); } catch { /* already there */ }
    // CLASS-REDEEM-REBIND-UNUSED — when the seat's token or key was first presented. Seats made before this column count as used.
    this.db.transaction(() => {
      const seats = this.db.query<{ name: string }, []>('PRAGMA table_info(compute_grant_seats)').all();
      if (seats.some(c => c.name === 'first_used_at')) return;
      this.db.exec('ALTER TABLE compute_grant_seats ADD COLUMN first_used_at TEXT');
      this.db.exec('UPDATE compute_grant_seats SET first_used_at = redeemed_at');
    }).immediate();
    this.db.transaction(() => {
      const columns = new Set(this.db.query<{ name: string }, []>('PRAGMA table_info(compute_grant_ledger)').all().map(c => c.name));
      for (const field of ['request_id TEXT', 'recover_state TEXT', 'recover_attempts INTEGER', 'recover_until INTEGER', 'recover_output TEXT']) {
        if (!columns.has(field.split(' ')[0]!)) this.db.exec(`ALTER TABLE compute_grant_ledger ADD COLUMN ${field}`);
      }
      this.db.exec('CREATE INDEX IF NOT EXISTS compute_grant_recovery ON compute_grant_ledger(seat_id, request_id) WHERE request_id IS NOT NULL');
    }).immediate();
  }

  recovery(seat: string, requestId: string) {
    return this.db.query<RecoveryRow, [string, string]>(`SELECT entry_id, job, job_ref, created_at,
      recover_state, recover_attempts, recover_until, recover_output FROM compute_grant_ledger
      WHERE seat_id=? AND request_id=? AND kind='settle' AND delta_micros<0 ORDER BY rowid DESC LIMIT 1`).get(seat, requestId);
  }

  // Fence a stalled worker by attempt number. A crashed relay can be replaced once its polling lease expires.
  claimRecovery(row: RecoveryRow, now: number, until: number) {
    return this.db.query(`UPDATE compute_grant_ledger SET recover_state='polling', recover_attempts=recover_attempts+1, recover_until=?
      WHERE entry_id=? AND recover_attempts=? AND (recover_state='open' OR (recover_state='polling' AND (recover_until IS NULL OR recover_until<=?)))`)
      .run(until, row.entry_id, row.recover_attempts, now).changes === 1;
  }

  finishRecovery(row: RecoveryRow, state: 'open' | 'failed' | 'recovered', output?: Record<string, unknown>) {
    const changed = this.db.query(`UPDATE compute_grant_ledger SET recover_state=?, recover_output=?, recover_until=NULL
      WHERE entry_id=? AND recover_state='polling' AND recover_attempts=?`)
      .run(state, output ? JSON.stringify(output) : null, row.entry_id, row.recover_attempts + 1).changes;
    if (changed !== 1) throw new Error('recovery ownership lost');
  }

  private iso(): string { return this.now().toISOString(); }

  createGrant(g: { label: string; provider: string; secretRef: string; budgetMicros: number; perSeatMicros: number; expiresAt: string; allow: string[]; runsPerHour: number; concurrent: number; validFrom?: string | null; keyPrefix?: string | null; workspace?: string | null; model?: string | null }): GrantRow {
    const id = newId('grant');
    this.db.query(`INSERT INTO compute_grants (id, label, provider, secret_ref, budget_micros, per_seat_micros, expires_at, allow_json, runs_per_hour, concurrent, status, created_at, revoked_at, valid_from, key_prefix, workspace, model) VALUES (?,?,?,?,?,?,?,?,?,?,'active',?,NULL,?,?,?,?)`).run(
      id, g.label, g.provider, g.secretRef, g.budgetMicros, g.perSeatMicros, g.expiresAt, JSON.stringify(g.allow), g.runsPerHour, g.concurrent, this.iso(), g.validFrom ?? null, g.keyPrefix ?? null, g.workspace ?? null, g.model ?? null);
    return this.grant(id)!;
  }
  grant(id: string): GrantRow | null { return this.db.query<GrantRow, [string]>('SELECT * FROM compute_grants WHERE id = ?').get(id) ?? null; }
  grants(): GrantRow[] { return this.db.query<GrantRow, []>('SELECT * FROM compute_grants ORDER BY created_at DESC').all(); }

  share(grantId: string, seats: number, expiresAt: string | null): CodeRow {
    if (!this.grant(grantId)) throw new Error(`no grant ${grantId}`);
    // One write transaction across both code kinds (credit · app): the two can never share a value.
    return this.db.transaction(() => {
      for (let i = 0; i < 5; i++) {
        const code = newShareCode();
        if (this.code(code) || this.appShare(code)) continue;
        this.db.query('INSERT INTO compute_grant_codes VALUES (?,?,?,?,?,NULL)').run(code, grantId, seats, expiresAt, this.iso());
        return this.code(code)!;
      }
      throw new Error('could not mint a unique code');
    }).immediate();
  }
  code(code: string): CodeRow | null { return this.db.query<CodeRow, [string]>('SELECT * FROM compute_grant_codes WHERE code = ?').get(code) ?? null; }
  codes(grantId: string): CodeRow[] { return this.db.query<CodeRow, [string]>('SELECT * FROM compute_grant_codes WHERE grant_id = ?').all(grantId); }
  seatsUsed(code: string): number { return this.db.query<{ n: number }, [string]>('SELECT COUNT(*) n FROM compute_grant_seats WHERE code = ? AND released_at IS NULL').get(code)!.n; }
  /** The holder gives the seat back: it stops at once (like a revoke) and its place on the code is free again. */
  releaseSeat(seatId: string): boolean {
    const iso = this.iso();
    return this.db.query('UPDATE compute_grant_seats SET revoked_at = COALESCE(revoked_at, ?), released_at = ? WHERE id = ? AND released_at IS NULL').run(iso, iso, seatId).changes > 0;
  }
  /** CLASS-CODE-MANY-PCS: a code of several seats whose every seat may use the whole budget is ONE share: its PCs spend it together,
   *  and more PCs never add money. */
  oneShare(grantId: string): boolean {
    return !!this.db.query(`SELECT 1 FROM compute_grants g JOIN compute_grant_codes c ON c.grant_id = g.id AND c.seats > 1
      WHERE g.id = ? AND g.per_seat_micros >= g.budget_micros`).get(grantId);
  }
  /** The keys that pay for this seat: its own, or every key of the code when its PCs share one. */
  seatKeys(grantId: string, seatId: string, live = false): KeyRow[] { return this.keys(grantId, { ...(this.oneShare(grantId) ? {} : { seatId }), live }); }
  seats(grantId: string): SeatRow[] { return this.db.query<SeatRow, [string]>('SELECT * FROM compute_grant_seats WHERE grant_id = ? ORDER BY redeemed_at').all(grantId); }
  /** The seat's credential was presented: from now on nobody takes it over without the retry key (one write per seat). */
  private used(seat: SeatRow | null): SeatRow | null {
    if (!seat || seat.first_used_at) return seat;
    const at = this.iso();
    // the token is checked again: a rebind that landed in between has already replaced it, and that new seat is still unused
    this.db.query('UPDATE compute_grant_seats SET first_used_at = ? WHERE id = ? AND token_sha256 = ? AND first_used_at IS NULL').run(at, seat.id, seat.token_sha256);
    return { ...seat, first_used_at: at };
  }
  /** Direct-delivery Codex can present only a live key issued here. Never mint from this lookup. */
  seatByLiveKey(key: string): SeatRow | null {
    return this.used(this.db.query<SeatRow, [string, string]>(`SELECT s.* FROM compute_grant_seats s
      JOIN compute_grant_keys k ON k.seat_id = s.id AND k.grant_id = s.grant_id
      WHERE k.key_sha256 = ? AND k.disabled_at IS NULL AND k.waiting_until IS NULL AND k.expires_at > ?`)
      .get(sha256(key), this.iso()) ?? null);
  }
  seatByToken(token: string): SeatRow | null { return this.used(this.db.query<SeatRow, [string]>('SELECT * FROM compute_grant_seats WHERE token_sha256 = ?').get(sha256(token)) ?? null); }

  /** At relay start: what happened to a seat before now is unknown (an older relay may have served it) → every seat counts as used. */
  closeRebinds(): number { return this.db.query('UPDATE compute_grant_seats SET first_used_at = redeemed_at WHERE first_used_at IS NULL').run().changes; }
  /** The seat a device has on the grant behind a code (any state). */
  seatOfDevice(code: string, installId: string): SeatRow | null {
    const c = this.code(code);
    return c ? this.db.query<SeatRow, [string, string]>('SELECT * FROM compute_grant_seats WHERE grant_id = ? AND install_hash = ?').get(c.grant_id, sha256(`install:${installId}`)) ?? null : null;
  }
  holdsRetryKey(seat: SeatRow, redeemKey: string): boolean { return seat.redeem_key_sha256 === sha256(`redeem:${redeemKey}`); }

  /** CLASS-REDEEM-REBIND-UNUSED — the seat this device may take back without its retry key: same code ⊕ device id · a one-seat code ·
   *  inside the window · token and keys never presented · nothing run or billed · not stopped or given back. null = no such seat. */
  rebindable(code: string, installId: string, windowMs: number): SeatRow | null {
    const c = this.code(code);
    if (!(windowMs > 0) || c?.seats !== 1) return null;
    const seat = this.db.query<SeatRow, [string, string, string]>('SELECT * FROM compute_grant_seats WHERE grant_id = ? AND install_hash = ? AND code = ?').get(c.grant_id, sha256(`install:${installId}`), code);
    if (!seat || seat.first_used_at || seat.revoked_at || seat.released_at) return null;
    const age = this.now().getTime() - Date.parse(seat.redeemed_at);
    if (!(age >= 0 && age <= windowMs)) return null;
    if (this.db.query('SELECT 1 FROM compute_grant_ledger WHERE seat_id = ?').get(seat.id)) return null;
    return seat;
  }

  recordDesktop(seat: SeatRow, report: DesktopReport, intervalMs: number) {
    const now = this.now();
    const cutoff = new Date(now.getTime() - intervalMs).toISOString();
    // Skip the write lock on hot seats. The conflict predicate also guards competing relay processes.
    const last = this.db.query<{ seen_at: string }, [string, string]>(
      'SELECT seen_at FROM compute_grant_desktop_seen WHERE "grant"=? AND seat=?').get(seat.grant_id, seat.id);
    if (last && last.seen_at > cutoff) return;
    this.db.query(`INSERT INTO compute_grant_desktop_seen ("grant", seat, version, platform, update_outcome, seen_at)
      VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT ("grant", seat) DO UPDATE SET version=excluded.version,
      platform=excluded.platform, update_outcome=excluded.update_outcome, seen_at=excluded.seen_at WHERE seen_at <= ?`)
      .run(seat.grant_id, seat.id, report.version, report.platform, report.update_outcome, now.toISOString(), cutoff);
  }

  desktopSeen(grant?: string): DesktopSeen[] {
    return this.db.query<DesktopSeen, [string | null, string | null]>(`SELECT d.*, s.name FROM compute_grant_desktop_seen d
      JOIN compute_grant_seats s ON s.id=d.seat AND s.grant_id=d."grant"
      WHERE (? IS NULL OR d."grant"=?) ORDER BY d."grant", s.name, d.seat`).all(grant ?? null, grant ?? null);
  }

  /** Why a code cannot be used now (null = usable). Does not consume a seat. */
  codeRefusal(code: string): RefusalCode | null {
    const c = this.code(code);
    if (!c) return 'unknown-code';
    const g = this.grant(c.grant_id);
    if (!g) return 'unknown-code';
    if (c.revoked_at) return 'code-revoked';
    if (g.status === 'revoked') return 'grant-revoked';
    const now = this.now().getTime();
    if (Date.parse(g.expires_at) <= now) return 'grant-expired';
    if (c.expires_at && Date.parse(c.expires_at) <= now) return 'code-expired';
    if (this.seatsUsed(code) >= c.seats) return 'seats-full';
    return null;
  }

  /** One seat for one install · returns the seat token (only its hash is kept). Atomic against the last free seat.
   *  The same install asking again with the same retry key (its answer was lost) gets the same seat with a fresh token. */
  redeem(code: string, installId: string, name: string, redeemKey?: string, rebindMs = 0): { ok: true; seat: SeatRow; token: string; retried: boolean; returned?: boolean; rebound?: boolean } | { ok: false; refusal: RefusalCode } {
    return this.db.transaction(() => {
      const c = this.code(code);
      if (!c) return { ok: false as const, refusal: 'unknown-code' as const };
      const installHash = sha256(`install:${installId}`);
      // Organization tickets remain consumed after release, but a live seat can recover a lost response.
      if (this.db.query('SELECT 1 FROM org_code_assignments WHERE code=?').get(code)) {
        const existing = this.db.query<SeatRow, [string]>('SELECT * FROM compute_grant_seats WHERE code=?').get(code);
        if (existing && (existing.revoked_at || existing.released_at || existing.install_hash !== installHash ||
            !redeemKey || existing.redeem_key_sha256 !== sha256(`redeem:${redeemKey}`)))
          return { ok: false as const, refusal: 'already-redeemed' as const };
      }
      const mine = this.db.query<SeatRow, [string, string]>('SELECT * FROM compute_grant_seats WHERE grant_id = ? AND install_hash = ?').get(c.grant_id, installHash);
      const refusal = this.codeRefusal(code);
      if (mine) {
        if (refusal === null && mine.released_at && !mine.withdrawn_at && mine.code === code && this.committed(c.grant_id, mine.id) >= this.grant(c.grant_id)!.per_seat_micros)
          return { ok: false as const, refusal: 'seat-cap-reached' as const };
        const sameKey = !!redeemKey && mine.redeem_key_sha256 === sha256(`redeem:${redeemKey}`) && mine.code === code;
        // CLASS-CODE-MANY-PCS: a PC that comes back (app put in again, code taken off and on) gets its place again. It adds no money.
        // ONE-PC-CODE-COMES-BACK: a place given back in the app comes back to that PC on every kind of code. It is the same seat, so what
        // it spent stays on it. A place the sharer withdrew stays withdrawn.
        if (!mine.withdrawn_at && mine.code === code && (mine.released_at ? refusal === null : this.oneShare(c.grant_id) && !mine.revoked_at && (refusal === null || refusal === 'seats-full'))) {
          const token = newSeatToken();
          this.db.query('UPDATE compute_grant_seats SET token_sha256 = ?, redeem_key_sha256 = ?, revoked_at = NULL, released_at = NULL WHERE id = ?')
            .run(sha256(token), redeemKey ? sha256(`redeem:${redeemKey}`) : null, mine.id);
          return { ok: true as const, seat: this.db.query<SeatRow, [string]>('SELECT * FROM compute_grant_seats WHERE id = ?').get(mine.id)!, token, retried: true, ...(mine.released_at ? { returned: true } : {}) };
        }
        // checked again inside the write lock: a first use that landed meanwhile keeps the seat where it is
        const rebind = !sameKey && !!redeemKey && rebindMs > 0 && (refusal === null || refusal === 'seats-full') && this.rebindable(code, installId, rebindMs)?.id === mine.id;
        const retry = rebind || (sameKey && !mine.revoked_at && (refusal === null || refusal === 'seats-full'));
        if (!retry) return { ok: false as const, refusal: refusal && (refusal !== 'seats-full' || (mine.released_at && !mine.withdrawn_at)) ? refusal : 'already-redeemed' as const };
        const token = newSeatToken();
        this.db.query('UPDATE compute_grant_seats SET token_sha256 = ? WHERE id = ?').run(sha256(token), mine.id);
        if (rebind) this.db.query('UPDATE compute_grant_seats SET redeem_key_sha256 = ? WHERE id = ?').run(sha256(`redeem:${redeemKey}`), mine.id);
        return { ok: true as const, seat: this.db.query<SeatRow, [string]>('SELECT * FROM compute_grant_seats WHERE id = ?').get(mine.id)!, token, retried: true, ...(rebind ? { rebound: true } : {}) };
      }
      if (refusal) return { ok: false as const, refusal };
      const token = newSeatToken();
      const id = newId('seat');
      this.db.query('INSERT INTO compute_grant_seats (id, grant_id, code, install_hash, name, token_sha256, redeemed_at, revoked_at, redeem_key_sha256) VALUES (?,?,?,?,?,?,?,NULL,?)')
        .run(id, c.grant_id, code, installHash, name.slice(0, 60) || 'member', sha256(token), this.iso(), redeemKey ? sha256(`redeem:${redeemKey}`) : null);
      return { ok: true as const, seat: this.db.query<SeatRow, [string]>('SELECT * FROM compute_grant_seats WHERE id = ?').get(id)!, token, retried: false };
    }).immediate();
  }

  /** Serialize the change and its undo values with job holds and key reservations. */
  setSeatLimit(id: string, perSeat: number, budget?: number) {
    return this.db.transaction(() => {
      const grant = this.grant(id);
      if (!grant) throw new Error('Unknown grant');
      if (grant.status === 'revoked' || Date.parse(grant.expires_at) <= this.now().getTime())
        throw new Error('Cannot change a revoked or expired grant');
      const total = budget ?? grant.budget_micros;
      if (![perSeat, total].every(n => Number.isSafeInteger(n) && n > 0)) throw new Error('Use a positive amount in USD or KRW');
      if (perSeat > total) throw new Error('Amount exceeds the grant budget');
      if (total < this.committed(id)) throw new Error('Budget is below committed spending');
      const change = newId('limit');
      this.db.query('UPDATE compute_grants SET per_seat_micros = ?, budget_micros = ? WHERE id = ?').run(perSeat, total, id);
      this.db.query('INSERT INTO compute_grant_limit_changes VALUES (?,?,?,?,?,?,?)')
        .run(change, id, this.iso(), grant.per_seat_micros, grant.budget_micros, perSeat, total);
      return { change, total, previous: grant };
    }).immediate();
  }
  revokeGrant(id: string): boolean { return this.db.query(`UPDATE compute_grants SET status='revoked', revoked_at=? WHERE id=? AND status IN ('active','paused')`).run(this.iso(), id).changes > 0; }
  /** No new run until `resume` (a run could not confirm its GPU stopped). */
  pauseGrant(id: string): boolean { return this.db.query(`UPDATE compute_grants SET status='paused' WHERE id=? AND status='active'`).run(id).changes > 0; }
  resumeGrant(id: string): boolean { return this.db.query(`UPDATE compute_grants SET status='active' WHERE id=? AND status='paused'`).run(id).changes > 0; }
  /** The sharer withdraws the seat: it stops and its device cannot come back. */
  revokeSeat(grantId: string, seatId: string): boolean {
    const iso = this.iso();
    return this.db.query('UPDATE compute_grant_seats SET revoked_at=COALESCE(revoked_at,?), withdrawn_at=? WHERE id=? AND grant_id=? AND withdrawn_at IS NULL').run(iso, iso, seatId, grantId).changes > 0;
  }
  /** The holder is giving the seat back: it stops now, `releaseSeat` follows once its keys are off. */
  stopSeat(grantId: string, seatId: string): boolean { return this.db.query('UPDATE compute_grant_seats SET revoked_at=? WHERE id=? AND grant_id=? AND revoked_at IS NULL').run(this.iso(), seatId, grantId).changes > 0; }
  revokeCode(grantId: string, code: string): boolean { return this.db.query('UPDATE compute_grant_codes SET revoked_at=? WHERE code=? AND grant_id=? AND revoked_at IS NULL').run(this.iso(), code, grantId).changes > 0; }

  /** Money committed: settled cost ⊕ holds still open (a hold is open until its settle or release row lands). */
  committed(grantId: string, seatId?: string): number {
    const where = seatId ? 'grant_id = ? AND seat_id = ?' : 'grant_id = ?';
    const args = seatId ? [grantId, seatId] : [grantId];
    // closed run = its real settled cost (even past its hold) · open run = its whole hold.
    const w = seatId ? 'h.grant_id = ? AND h.seat_id = ?' : 'h.grant_id = ?';
    const r = this.db.query<{ settled: number; open: number }, string[]>(
      `SELECT (SELECT COALESCE(SUM(-delta_micros),0) FROM compute_grant_ledger WHERE kind='settle' AND ${where}) settled,
              (SELECT COALESCE(SUM(-h.delta_micros),0) FROM compute_grant_ledger h WHERE h.kind='hold' AND ${w}
                 AND NOT EXISTS (SELECT 1 FROM compute_grant_ledger s WHERE s.grant_id=h.grant_id AND s.job_ref=h.job_ref AND s.kind='settle')) open`).get(...args, ...args)!;
    return r.settled + r.open + this.keyCommitted(grantId, seatId);
  }
  /** A live key counts its whole limit (the provider may spend up to it) · a disabled key counts what it really used
   *  (unknown = its whole limit). */
  private keyCommitted(grantId: string, seatId?: string): number {
    const where = seatId ? 'grant_id = ? AND seat_id = ?' : 'grant_id = ?';
    const args = seatId ? [grantId, seatId] : [grantId];
    return this.db.query<{ n: number }, string[]>(
      `SELECT COALESCE(SUM(CASE WHEN disabled_at IS NULL THEN limit_micros ELSE COALESCE(final_usage_micros, limit_micros) END),0) n FROM compute_grant_keys WHERE ${where}`).get(...args)!.n;
  }
  spent(grantId: string, seatId?: string): number {
    const where = seatId ? 'grant_id = ? AND seat_id = ?' : 'grant_id = ?';
    const args = seatId ? [grantId, seatId] : [grantId];
    return this.db.query<{ s: number }, string[]>(`SELECT COALESCE(SUM(-delta_micros),0) s FROM compute_grant_ledger WHERE kind='settle' AND ${where}`).get(...args)!.s;
  }
  private openHolds(seatId: string): number {
    return this.db.query<{ n: number }, [string]>(
      `SELECT COUNT(*) n FROM compute_grant_ledger h WHERE h.seat_id = ? AND h.kind='hold'
         AND NOT EXISTS (SELECT 1 FROM compute_grant_ledger s WHERE s.grant_id = h.grant_id AND s.job_ref = h.job_ref AND s.kind='settle')`).get(seatId)!.n;
  }
  private runsSince(seatId: string, sinceIso: string): number {
    return this.db.query<{ n: number }, [string, string]>(`SELECT COUNT(*) n FROM compute_grant_ledger WHERE seat_id = ? AND kind='hold' AND created_at >= ?`).get(seatId, sinceIso)!.n;
  }

  /** The one admission door: every check and the hold in one write transaction (two seats cannot both take the last dollar). */
  admitRun(token: string, job: { id: string; runnable: boolean; holdMicros: number; maxRunsPerSeat?: number }):
    { ok: true; grant: GrantRow; seat: SeatRow; jobRef: string } | { ok: false; refusal: RefusalCode; grant?: GrantRow; seat?: SeatRow } {
    return this.db.transaction(() => {
      const seat = this.seatByToken(token);
      if (!seat) return { ok: false as const, refusal: 'unknown-seat' as const };
      const grant = this.grant(seat.grant_id)!;
      const no = (refusal: RefusalCode) => ({ ok: false as const, refusal, grant, seat });
      if (seat.revoked_at) return no('seat-revoked');
      if (grant.status === 'revoked') return no('grant-revoked');
      if (grant.status === 'paused') return no('grant-paused');
      const now = this.now();
      if (Date.parse(grant.expires_at) <= now.getTime()) return no('grant-expired');
      if (!(JSON.parse(grant.allow_json) as string[]).includes(job.id)) return no('job-not-allowed');
      if (!job.runnable) return no('job-not-ready');
      if (this.committed(grant.id) + job.holdMicros > grant.budget_micros) return no('budget-exhausted');
      if (this.committed(grant.id, seat.id) + job.holdMicros > grant.per_seat_micros) return no('seat-cap-reached');
      if (this.openHolds(seat.id) >= grant.concurrent) return no('busy');
      if (this.runsSince(seat.id, new Date(now.getTime() - 3600_000).toISOString()) >= grant.runs_per_hour) return no('rate-limited');
      if (job.maxRunsPerSeat !== undefined) {
        // Each hold counts until a zero-cost settlement returns it in full.
        const live = this.db.query<{ n: number }, [string, string]>(
          `SELECT COUNT(*) n FROM compute_grant_ledger h
           LEFT JOIN compute_grant_ledger s ON s.grant_id=h.grant_id AND s.job_ref=h.job_ref AND s.kind='settle'
           WHERE h.seat_id=? AND h.job=? AND h.kind='hold' AND (s.delta_micros IS NULL OR s.delta_micros<0)`
        ).get(seat.id, job.id)!.n;
        const cap = Math.max(1, Math.min(Number.MAX_SAFE_INTEGER, Math.trunc(job.maxRunsPerSeat)));
        if (live >= cap) return no('seat-cap-reached');
      }
      const jobRef = newId('run');
      this.db.query(`INSERT INTO compute_grant_ledger (entry_id,grant_id,seat_id,job_ref,job,kind,delta_micros,seconds,created_at) VALUES (?,?,?,?,?,'hold',?,NULL,?)`).run(newId('led'), grant.id, seat.id, jobRef, job.id, -job.holdMicros, now.toISOString());
      return { ok: true as const, grant, seat, jobRef };
    }).immediate();
  }

  /** Close a run: settle the real cost — an overrun past the hold is kept in the ledger (it counts against the budget, so the
   *  next admission sees it) — and release what the run did not use. Idempotent. */
  settle(grantId: string, jobRef: string, costMicros: number, seconds: number, requestId?: string): { settled: number; released: number; overrun: number } {
    return this.db.transaction(() => {
      const hold = this.db.query<{ seat_id: string; job: string; delta_micros: number }, [string, string]>(`SELECT seat_id, job, delta_micros FROM compute_grant_ledger WHERE grant_id=? AND job_ref=? AND kind='hold'`).get(grantId, jobRef);
      if (!hold) throw new Error(`no hold ${jobRef}`);
      const held = -hold.delta_micros;
      const settled = Math.max(0, Math.round(costMicros));
      const released = Math.max(0, held - settled);
      const iso = this.iso();
      this.db.query(`INSERT OR IGNORE INTO compute_grant_ledger (entry_id,grant_id,seat_id,job_ref,job,kind,delta_micros,seconds,created_at,request_id,recover_state,recover_attempts) VALUES (?,?,?,?,?,'settle',?,?,?,?,?,?)`).run(newId('led'), grantId, hold.seat_id, jobRef, hold.job, -settled, seconds, iso,
        settled && requestId ? requestId : null, settled && requestId ? 'open' : null, settled && requestId ? 0 : null);
      this.db.query(`INSERT OR IGNORE INTO compute_grant_ledger (entry_id,grant_id,seat_id,job_ref,job,kind,delta_micros,seconds,created_at) VALUES (?,?,?,?,?,'release',?,NULL,?)`).run(newId('led'), grantId, hold.seat_id, jobRef, hold.job, released, iso);
      return { settled, released, overrun: Math.max(0, settled - held) };
    }).immediate();
  }

  /** A run whose GPU could not be confirmed stopped: the whole hold is charged and the grant paused in one transaction
   *  (a crash between the two can never leave money spent with the grant still open). */
  settleFullAndPause(grantId: string, jobRef: string, seconds: number): void {
    this.db.transaction(() => {
      const hold = this.db.query<{ delta_micros: number }, [string, string]>(`SELECT delta_micros FROM compute_grant_ledger WHERE grant_id=? AND job_ref=? AND kind='hold'`).get(grantId, jobRef);
      if (!hold) throw new Error(`no hold ${jobRef}`);
      this.settle(grantId, jobRef, -hold.delta_micros, seconds);
      this.pauseGrant(grantId);
    }).immediate();
  }

  /** Holds whose run cannot still be going (older than maxAgeMs) are closed at the full hold and their grant paused — the conservative answer. */
  sweepStaleHolds(maxAgeMs: number): number {
    const cutoff = new Date(this.now().getTime() - maxAgeMs).toISOString();
    const open = this.db.query<{ grant_id: string; job_ref: string; delta_micros: number }, [string]>(
      `SELECT grant_id, job_ref, delta_micros FROM compute_grant_ledger h WHERE kind='hold' AND created_at < ?
         AND NOT EXISTS (SELECT 1 FROM compute_grant_ledger s WHERE s.grant_id=h.grant_id AND s.job_ref=h.job_ref AND s.kind='settle')`).all(cutoff);
    // the relay died mid-run: the GPU may still be billing → charge the whole hold and pause the grant until the sharer checks
    for (const h of open) this.settleFullAndPause(h.grant_id, h.job_ref, 0);
    return open.length;
  }

  runs(grantId: string): Array<{ seat_id: string; job: string; job_ref: string; cost: number; seconds: number | null; at: string }> {
    return this.db.query<{ seat_id: string; job: string; job_ref: string; cost: number; seconds: number | null; at: string }, [string]>(
      `SELECT seat_id, job, job_ref, -delta_micros cost, seconds, created_at at FROM compute_grant_ledger WHERE grant_id=? AND kind='settle' ORDER BY created_at`).all(grantId);
  }
  // ── kind: app — one code door, an app instead of credit (DESKTOP-APPS-FIND-RUN PR2 · DESKTOP-SHELL-REDESIGN §5h ⑥) ──
  /** Mint a code for an app (the manifest is checked by the caller · seats null = anyone with the code). */
  shareApp(a: { appId: string; label: string; manifestJson: string; seats: number | null; expiresAt: string | null }): AppShareRow {
    return this.db.transaction(() => {
      for (let i = 0; i < 5; i++) {
        const code = newShareCode();
        if (this.code(code) || this.appShare(code)) continue;
        this.db.query('INSERT INTO shared_apps VALUES (?,?,?,?,?,?,?,NULL)').run(code, a.appId, a.label, a.manifestJson, a.seats, a.expiresAt, this.iso());
        return this.appShare(code)!;
      }
      throw new Error('could not mint a unique code');
    }).immediate();
  }
  appShare(code: string): AppShareRow | null { return this.db.query<AppShareRow, [string]>('SELECT * FROM shared_apps WHERE code = ?').get(code) ?? null; }
  appShares(): AppShareRow[] { return this.db.query<AppShareRow, []>('SELECT * FROM shared_apps ORDER BY created_at DESC').all(); }
  appRedeems(code: string): number { return this.db.query<{ n: number }, [string]>('SELECT COUNT(*) n FROM shared_app_redeems WHERE code = ?').get(code)!.n; }
  /** Why an app code cannot be used now (null = usable) — the same refusal words as a credit code. */
  appShareRefusal(code: string, installId?: string): RefusalCode | null {
    const s = this.appShare(code);
    if (!s) return 'unknown-code';
    if (s.revoked_at) return 'code-revoked';
    if (s.expires_at && Date.parse(s.expires_at) <= this.now().getTime()) return 'code-expired';
    const again = installId ? !!this.db.query('SELECT 1 FROM shared_app_redeems WHERE code = ? AND install_hash = ?').get(code, sha256(`install:${installId}`)) : false;
    if (!again && s.seats !== null && this.appRedeems(code) >= s.seats) return 'seats-full';
    return null;
  }
  /** One install takes the app (the same install again = the same answer, no seat used twice). Atomic against the last seat. */
  redeemApp(code: string, installId: string, name: string): { ok: true; share: AppShareRow } | { ok: false; refusal: RefusalCode } {
    return this.db.transaction(() => {
      const refusal = this.appShareRefusal(code, installId);
      if (refusal) return { ok: false as const, refusal };
      this.db.query('INSERT OR IGNORE INTO shared_app_redeems VALUES (?,?,?,?)').run(code, sha256(`install:${installId}`), name.slice(0, 60) || 'member', this.iso());
      return { ok: true as const, share: this.appShare(code)! };
    }).immediate();
  }
  revokeAppShare(code: string): boolean { return this.db.query('UPDATE shared_apps SET revoked_at=? WHERE code=? AND revoked_at IS NULL').run(this.iso(), code).changes > 0; }

  // ── class code v1 — official per-seat keys (내부 문서 `COMPUTE-GRANT` §9) ──
  /** Reserve one key's limit against the grant budget (one write transaction · the reservation is the budget check).
   *  The provider call happens after; `keyMinted` fills it in, `dropKeyReservation` undoes a key that was never made. */
  reserveKey(grantId: string, seatId: string, limitMicros: number, expiresAt: string, namePrefix: string, maxKeys: number, opts: { early?: boolean; pendingGraceMs?: number } = {}):
    { ok: true; id: string; name: string; waitingUntil: string | null } | { ok: false; refusal: RefusalCode } {
    opts = { pendingGraceMs: 60_000, ...opts }; // 출처: graphs/policies/compute-grant.yaml llm_keys.*.pending_mint_grace_sec (callers pass it)
    return this.db.transaction(() => {
      const g = this.grant(grantId);
      if (!g) return { ok: false as const, refusal: 'unknown-code' as const };
      if (g.status === 'revoked') return { ok: false as const, refusal: 'grant-revoked' as const };
      if (g.status === 'paused') return { ok: false as const, refusal: 'grant-paused' as const };
      if (Date.parse(g.expires_at) <= this.now().getTime()) return { ok: false as const, refusal: 'grant-expired' as const };
      // before `valid_from`: a redeem waits · a printed sheet may be made early (its keys stay off until then)
      const early = !!g.valid_from && Date.parse(g.valid_from) > this.now().getTime();
      if (early && !opts.early) return { ok: false as const, refusal: 'not-yet-open' as const };
      // one mint per seat at a time: a seat whose key is being made right now waits. A mint whose answer was lost longer ago
      // stays reserved and tracked (the sync adopts and switches it off when it shows up) but no longer blocks the seat.
      const since = new Date(this.now().getTime() - opts.pendingGraceMs!).toISOString();
      if (this.db.query('SELECT 1 FROM compute_grant_keys WHERE seat_id = ? AND provider_hash IS NULL AND disabled_at IS NULL AND created_at >= ?').get(seatId, since)) return { ok: false as const, refusal: 'busy' as const };
      const n = this.db.query<{ n: number }, [string]>('SELECT COUNT(*) n FROM compute_grant_keys WHERE grant_id = ?').get(grantId)!.n;
      // names never repeat a live number: the next number is past the highest ever reserved in this grant
      const seq = this.db.query<{ m: number }, [string]>('SELECT COALESCE(MAX(seq), 0) m FROM compute_grant_keys WHERE grant_id = ?').get(grantId)!.m + 1;
      if (n >= maxKeys || this.committed(grantId) + limitMicros > g.budget_micros) return { ok: false as const, refusal: 'budget-exhausted' as const };
      // The owner may have lowered the limit while the issuer was awaiting the provider.
      if (this.committed(grantId, seatId) + limitMicros > g.per_seat_micros) return { ok: false as const, refusal: 'seat-cap-reached' as const };
      const id = newId('key');
      // class-001-<grant>, class-002-<grant> … (대표 «키 이름 <prefix>-<n>») — the grant id makes it unique across grants on the same
      // provider account (a lost mint is looked up by this name: it must never match another grant's key · Terra #44400 ⓕ)
      const name = `${namePrefix}-${String(seq).padStart(3, '0')}-${grantId.replace(/^grant_/, '')}`;
      const waitingUntil = early ? g.valid_from! : null;
      this.db.query('INSERT INTO compute_grant_keys (id, grant_id, seat_id, name, limit_micros, expires_at, created_at, waiting_until, seq) VALUES (?,?,?,?,?,?,?,?,?)')
        .run(id, grantId, seatId, name, limitMicros, expiresAt, this.iso(), waitingUntil, seq);
      return { ok: true as const, id, name, waitingUntil };
    }).immediate();
  }
  keyOpened(id: string): void { this.db.query('UPDATE compute_grant_keys SET waiting_until = NULL WHERE id = ?').run(id); }
  keyMinted(id: string, providerHash: string, keySha256: string): void {
    this.db.query('UPDATE compute_grant_keys SET provider_hash = ?, key_sha256 = ? WHERE id = ?').run(providerHash, keySha256, id);
  }
  /** The provider definitely made no key (or the key it made is already disabled at zero use). */
  dropKeyReservation(id: string): void { this.db.query('DELETE FROM compute_grant_keys WHERE id = ? AND provider_hash IS NULL').run(id); }
  keys(grantId: string, opts: { seatId?: string; live?: boolean } = {}): KeyRow[] {
    const conds = ['grant_id = ?']; const args: string[] = [grantId];
    if (opts.seatId) { conds.push('seat_id = ?'); args.push(opts.seatId); }
    if (opts.live) conds.push('disabled_at IS NULL');
    return this.db.query<KeyRow, string[]>(`SELECT * FROM compute_grant_keys WHERE ${conds.join(' AND ')} ORDER BY created_at`).all(...args);
  }
  key(id: string): KeyRow | null { return this.db.query<KeyRow, [string]>('SELECT * FROM compute_grant_keys WHERE id = ?').get(id) ?? null; }
  keyUsage(id: string, usageMicros: number): void { this.db.query('UPDATE compute_grant_keys SET usage_micros = ?, usage_at = ? WHERE id = ?').run(Math.max(0, Math.round(usageMicros)), this.iso(), id); }
  /** finalUsage null = the provider could not tell (the whole limit stays counted). */
  keyDisabled(id: string, finalUsageMicros: number | null): void {
    this.db.query('UPDATE compute_grant_keys SET disabled_at = COALESCE(disabled_at, ?), final_usage_micros = ? WHERE id = ?').run(this.iso(), finalUsageMicros === null ? null : Math.max(0, Math.round(finalUsageMicros)), id);
  }
  /** A seat with no key and no money on it, taken just now, is given back (its key could not be reserved). */
  dropFreshSeat(seatId: string): void {
    this.db.query('DELETE FROM compute_grant_seats WHERE id = ? AND NOT EXISTS (SELECT 1 FROM compute_grant_keys WHERE seat_id = ? AND disabled_at IS NULL) AND NOT EXISTS (SELECT 1 FROM compute_grant_ledger WHERE seat_id = ?)').run(seatId, seatId, seatId);
  }
  /** The device got nothing for this redeem: a seat made for it goes, a seat that had come back is given back again (it would
   *  hold the place of the code with no token anywhere). One whose key may still work stays, like a give-back that is not done. */
  undoRedeem(r: { seat: SeatRow; retried: boolean; returned?: boolean }): void {
    if (!r.retried) return this.dropFreshSeat(r.seat.id);
    if (r.returned && !this.keys(r.seat.grant_id, { seatId: r.seat.id, live: true }).length) this.releaseSeat(r.seat.id);
  }
  /** A seat for a printed key sheet (no code · no device) — the sheet itself is the ticket. */
  sheetSeat(grantId: string, name: string): SeatRow {
    const id = newId('seat');
    this.db.query('INSERT INTO compute_grant_seats (id, grant_id, code, install_hash, name, token_sha256, redeemed_at, revoked_at, redeem_key_sha256) VALUES (?,?,?,?,?,?,?,NULL,NULL)')
      .run(id, grantId, 'SHEET', sha256(`sheet:${id}`), name.slice(0, 60), sha256(newSeatToken()), this.iso());
    return this.db.query<SeatRow, [string]>('SELECT * FROM compute_grant_seats WHERE id = ?').get(id)!;
  }

  close(): void { this.db.close(); }
}

export interface KeyRow {
  id: string; grant_id: string; seat_id: string; name: string; provider_hash: string | null; key_sha256: string | null;
  limit_micros: number; expires_at: string; created_at: string; usage_micros: number; usage_at: string | null;
  disabled_at: string | null; final_usage_micros: number | null; waiting_until: string | null; seq: number;
}

export interface AppShareRow { code: string; app_id: string; label: string; manifest_json: string; seats: number | null; expires_at: string | null; created_at: string; revoked_at: string | null }
