// Elan ledger — the instance rows of every Elan template (state · lock · warm pool). One JSON file per template under the world's
// ledger root, every change under one O_EXCL file lock (src/kit/tick-lock). The lock rule (RFC §10 «동시성»): one ACTIVE instance
// per template ∧ area; the pool rule: at most `max_active` active per template · at most `max_warm` dormant-warm per template.
// Lanes (ELAN-ORGAN-PART-AREA · 12-04): an organ part whose member declares an isolation (worktree · pod) claims with a `lane` (its
// organ lease) — rows on the same area with DIFFERENT lanes run together (each has its own isolated body); a row without a lane still
// holds the whole area, and a lane-less claim is still locked by any active row there.
// States: active → done | failed (the work verdict) → dormant (warm · process 0 · its id, memory and area kept) | retired.
// An active row is an orphan (its holder died) — the next claim retires it — when ANY of (ELAN-LEDGER-STALE-CLAIM · 12-04 run4):
//   · its holder process is gone: same host as this ledger reader ∧ `holderPid` not alive (kill -0) — a SIGKILL/OOM leaves no end()
//   · its lease lapsed (holder on ANOTHER host): `heartbeatAt` older than the row's `leaseMs` (the holder heartbeats every leaseMs/3)
//   · its last tick is older than the template's wall budget (the old rule · rows written before heartbeats existed)
// Before this, only the wall rule existed — a dead process's claim held «one active per area» for wall_min (run4: promo refused).
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { acquireTickLock } from '../../kit/tick-lock/index.js';

export type ElanState = 'active' | 'done' | 'failed' | 'dormant' | 'retired';
export interface ElanRow {
  readonly id: string;
  readonly template: string;
  /** Organ role of this instance, when it was created by a captain. */
  role?: string | null;
  readonly area: string;
  state: ElanState;
  /** +1 on every wake (a warm reuse is a new generation of the same instance). */
  generation: number;
  goal: string;
  owner: string;
  parent: string | null;
  holder: string | null;
  /** The isolated lane inside the area (an organ part's lease) — null = the whole area. */
  lane?: string | null;
  /** The holder's process (pid on `holderHost`) — a reader on the same host retires the row when the pid is gone. */
  holderPid?: number | null;
  holderHost?: string | null;
  /** The holder's liveness lease: renewed by heartbeat(); a row whose heartbeat is older than leaseMs is an orphan on any host. */
  heartbeatAt?: string | null;
  leaseMs?: number | null;
  claimedAt: string;
  lastTickAt: string;
  endedAt: string | null;
  warmUntil: string | null;
  stopRequested: string | null;
  /** A spawned worker may still exist; an orphan must not be retired without confirmed cleanup. */
  cleanupPending?: boolean;
  /** Notes for the Elan from any surface (els tab · telegram · desktop · CLI · a supervisor) — drained by its next tick (ELAN-V5 S12.c). */
  inbox?: { at: string; from: string; text: string }[];
  reason: string | null;
  /** The last completed life verdict, retained after the row becomes dormant or retired. */
  verdict?: 'done' | 'failed' | null;
  /** A blocked execution retains the binary failed verdict for existing consumers. */
  outcome?: 'blocked' | null;
  weight: string | null;
  steps: number;
}

export type ElanClaim =
  | { readonly ok: true; readonly row: ElanRow; readonly warm: boolean; readonly orphansRetired: readonly string[] }
  | { readonly ok: false; readonly refused: 'locked' | 'pool-full' | 'busy'; readonly detail: string };

export interface ElanLedger {
  claim(input: { template: string; area: string; goal: string; owner: string; parent: string | null; holder: string; maxActive: number; staleMs: number; reuse: string | null;
    /** An isolated lane inside the area (null/absent = the whole area). */
    lane?: string | null;
    /** Prefer a matching organ role; a role-unknown legacy row is a fallback. */
    role?: string | null;
    /** Resolve the last role from durable pre-role organ records; called under the ledger lock. */
    legacyRole?: (row: Readonly<ElanRow>) => string | null;
    /** The claiming process (default: the pid the holder token names) and its liveness lease (null = no lease · the wall rule only). */
    holderPid?: number; leaseMs?: number | null }): ElanClaim;
  /** The holder renews its liveness lease (null = the row is no longer this holder's active row — stop heartbeating). */
  heartbeat(id: string, holder: string): ElanRow | null;
  update(id: string, holder: string, patch: Partial<Pick<ElanRow, 'lastTickAt' | 'steps' | 'weight' | 'reason' | 'outcome' | 'cleanupPending'>>): ElanRow | null;
  /** The work verdict (done | failed), then dormant (warm) or retired. */
  end(id: string, holder: string, verdict: 'done' | 'failed', reason: string | null, warmMin: number | null, maxWarm: number): ElanRow | null;
  requestStop(id: string, reason: string): ElanRow | null;
  /** One door for a note to an active Elan, whatever the surface — the Elan takes it at its next tick. */
  requestNote(id: string, from: string, text: string): ElanRow | null;
  /** The holder drains its inbox (oldest first). */
  takeNotes(id: string, holder: string): { from: string; text: string }[];
  list(template?: string): ElanRow[];
  get(id: string): ElanRow | null;
}

const LOCK_TRIES = 200; // not-policy: spin bound of a millisecond-scale critical section
const LOCK_WAIT_MS = 5; // not-policy: spin step

/** kill -0: ESRCH = gone · EPERM = alive (another user's process) · anything else = assume alive (never retire on doubt). */
export function pidAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code !== 'ESRCH'; }
}

/** The pid a holder token names (`cli-<pid>-<nonce>` · elan-cli) — null when the token does not carry one (then the pid rule is off). */
export function holderPidOf(holder: string): number | null {
  const m = /^cli-(\d+)-/u.exec(holder);
  return m ? Number(m[1]) : null;
}

/** Why an active row is an orphan now (null = its holder is alive as far as this reader can observe). */
export function orphanWhy(row: ElanRow, t: number, staleMs: number, here: { host: string; alive: (pid: number) => boolean }): string | null {
  if (row.state !== 'active') return null;
  if (row.holderPid && row.holderHost === here.host && !here.alive(row.holderPid)) return `orphan: holder pid ${row.holderPid} on ${row.holderHost} is gone`;
  // the lease is the cross-host rule: on the holder's own host the pid answer is exact (and a sim's fake clock never retires a live row)
  if (row.holderHost !== here.host && row.leaseMs && row.heartbeatAt && t - Date.parse(row.heartbeatAt) > row.leaseMs) return `orphan: lease lapsed (no heartbeat since ${row.heartbeatAt} · lease ${Math.round(row.leaseMs / 1000)}s)`;
  if (t - Date.parse(row.lastTickAt) > staleMs) return `orphan: no tick since ${row.lastTickAt}`;
  return null;
}

export function createElanLedger(root: string, now: () => Date, opts: { readonly host?: string; readonly alive?: (pid: number) => boolean } = {}): ElanLedger {
  mkdirSync(root, { recursive: true });
  const here = { host: opts.host ?? hostname(), alive: opts.alive ?? pidAlive };
  const fileOf = (template: string) => join(root, `${template}.json`);
  const read = (template: string): ElanRow[] => {
    const f = fileOf(template);
    if (!existsSync(f)) return [];
    const v = JSON.parse(readFileSync(f, 'utf8')) as { rows?: ElanRow[] } | null;
    if (!v || !Array.isArray(v.rows)) throw new Error(`invalid Elan ledger: ${f}`);
    return v.rows;
  };
  const write = (template: string, rows: ElanRow[]): void => {
    const f = fileOf(template); const tmp = `${f}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify({ schema: 1, rows }, null, 1));
    renameSync(tmp, f);
  };
  const locked = <T>(template: string, fn: (rows: ElanRow[]) => { rows: ElanRow[] | null; out: T }): T | { busy: true } => {
    for (let i = 0; i < LOCK_TRIES; i++) {
      const lock = acquireTickLock(root, now(), { fileName: `${template}.lock` });
      if (!lock.held && 'release' in lock) {
        try {
          const r = fn(read(template));
          if (r.rows) write(template, r.rows);
          return r.out;
        } finally { lock.release(); }
      }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, LOCK_WAIT_MS);
    }
    return { busy: true };
  };
  const templateOf = (id: string): string => /^elan-(.+)-\d+$/u.exec(id)?.[1] ?? '';
  const busy = (v: unknown): v is { busy: true } => !!v && typeof v === 'object' && 'busy' in (v as object);

  return {
    claim(input) {
      const r = locked(input.template, (rows): { rows: ElanRow[] | null; out: ElanClaim } => {
        const t = now(); const nowIso = t.toISOString();
        const orphans: string[] = [];
        for (const row of rows) {
          const why = orphanWhy(row, t.getTime(), input.staleMs, here);
          if (why && !row.cleanupPending) { row.state = 'retired'; row.reason = why; row.endedAt = nowIso; row.holder = null; orphans.push(row.id); }
        }
        for (const row of rows) if (row.state === 'dormant' && row.warmUntil && Date.parse(row.warmUntil) <= t.getTime()) { row.state = 'retired'; row.reason = 'warm ttl'; }
        const lane = input.lane ?? null;
        const holder = rows.find(x => x.state === 'active' && x.area === input.area && (lane === null || (x.lane ?? null) === null || x.lane === lane));
        if (holder) return { rows: orphans.length ? rows : null, out: { ok: false, refused: 'locked', detail: `${holder.id} is active on this area${holder.lane ? ` (lane ${holder.lane})` : ''} (one active per area${lane ? ' lane' : ''})` } };
        const active = rows.filter(x => x.state === 'active').length;
        if (active >= input.maxActive) return { rows: orphans.length ? rows : null, out: { ok: false, refused: 'pool-full', detail: `${active} active ≥ max_active ${input.maxActive}` } };
        // Prefer a known matching role, but preserve pre-role warm reuse when no role can be recovered.
        // A known different role is never borrowed, even for an explicit reuse request.
        const candidates = rows.filter(x => x.state === 'dormant' && x.area === input.area && (input.reuse === null || x.id === input.reuse))
          .map(row => ({ row, role: input.role ? (row.role ?? input.legacyRole?.(row) ?? null) : null }))
          .filter(x => !input.role || x.role === null || x.role === input.role)
          .sort((a, b) => Number(b.role === input.role && !!input.role) - Number(a.role === input.role && !!input.role)
            || (b.row.endedAt ?? '').localeCompare(a.row.endedAt ?? ''));
        const warm = candidates[0]?.row;
        if (input.reuse !== null && !warm) return { rows: orphans.length ? rows : null, out: { ok: false, refused: 'locked', detail: `${input.reuse} is not dormant on this area` } };
        const base = { state: 'active' as const, goal: input.goal, owner: input.owner, parent: input.parent, holder: input.holder, lane: input.lane ?? null, role: input.role ?? null,
          holderPid: input.holderPid ?? holderPidOf(input.holder), holderHost: here.host, heartbeatAt: nowIso, leaseMs: input.leaseMs ?? null, claimedAt: nowIso, lastTickAt: nowIso,
          endedAt: null, warmUntil: null, stopRequested: null, reason: null, verdict: null, outcome: null, weight: null, steps: 0 };
        if (warm) {
          Object.assign(warm, base, { generation: warm.generation + 1 });
          return { rows, out: { ok: true, row: { ...warm }, warm: true, orphansRetired: orphans } };
        }
        const seq = rows.reduce((m, x) => Math.max(m, Number(/-(\d+)$/u.exec(x.id)?.[1] ?? 0)), 0) + 1;
        const row: ElanRow = { id: `elan-${input.template}-${seq}`, template: input.template, area: input.area, generation: 1, ...base };
        rows.push(row);
        return { rows, out: { ok: true, row: { ...row }, warm: false, orphansRetired: orphans } };
      });
      return busy(r) ? { ok: false, refused: 'busy', detail: 'ledger lock not taken' } : r;
    },
    heartbeat(id, holder) {
      const r = locked(templateOf(id), (rows) => {
        const row = rows.find(x => x.id === id && x.holder === holder && x.state === 'active');
        if (!row) return { rows: null, out: null };
        row.heartbeatAt = now().toISOString();
        return { rows, out: { ...row } };
      });
      return busy(r) ? null : r;
    },
    update(id, holder, patch) {
      const r = locked(templateOf(id), (rows) => {
        const row = rows.find(x => x.id === id && x.holder === holder && x.state === 'active');
        if (!row) return { rows: null, out: null };
        Object.assign(row, patch, { heartbeatAt: now().toISOString() });
        return { rows, out: { ...row } };
      });
      return busy(r) ? null : r;
    },
    end(id, holder, verdict, reason, warmMin, maxWarm) {
      const r = locked(templateOf(id), (rows) => {
        const row = rows.find(x => x.id === id && x.holder === holder && x.state === 'active');
        if (!row) return { rows: null, out: null };
        const t = now();
        row.endedAt = t.toISOString(); row.reason = reason ?? verdict; row.verdict = verdict; row.holder = null; row.cleanupPending = false;
        if (warmMin !== null && maxWarm > 0) {
          row.state = 'dormant'; row.warmUntil = new Date(t.getTime() + warmMin * 60_000).toISOString();
          const warmRows = rows.filter(x => x.state === 'dormant').sort((a, b) => (a.endedAt ?? '').localeCompare(b.endedAt ?? ''));
          for (const old of warmRows.slice(0, Math.max(0, warmRows.length - maxWarm))) { old.state = 'retired'; old.reason = 'warm pool full'; }
        } else row.state = 'retired';
        return { rows, out: { ...row, verdict } as ElanRow };
      });
      return busy(r) ? null : r;
    },
    requestStop(id, reason) {
      const r = locked(templateOf(id), (rows) => {
        const row = rows.find(x => x.id === id && x.state === 'active');
        if (!row) return { rows: null, out: null };
        row.stopRequested = reason;
        return { rows, out: { ...row } };
      });
      return busy(r) ? null : r;
    },
    requestNote(id, from, text) {
      const r = locked(templateOf(id), (rows) => {
        const row = rows.find(x => x.id === id && x.state === 'active');
        if (!row) return { rows: null, out: null };
        (row.inbox ??= []).push({ at: now().toISOString(), from, text });
        return { rows, out: { ...row } };
      });
      return busy(r) ? null : r;
    },
    takeNotes(id, holder) {
      const r = locked(templateOf(id), (rows) => {
        const row = rows.find(x => x.id === id && x.holder === holder && x.state === 'active');
        if (!row?.inbox?.length) return { rows: null, out: [] as { from: string; text: string }[] };
        const out = row.inbox.map(n => ({ from: n.from, text: n.text }));
        row.inbox = [];
        return { rows, out };
      });
      return busy(r) ? [] : r;
    },
    list(template) {
      if (template) return read(template);
      if (!existsSync(root)) return [];
      return (require('node:fs') as typeof import('node:fs')).readdirSync(root).filter(f => f.endsWith('.json')).flatMap(f => read(f.slice(0, -5)));
    },
    get(id) { return read(templateOf(id)).find(x => x.id === id) ?? null; },
  };
}
