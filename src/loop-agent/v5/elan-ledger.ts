// Elan ledger — the instance rows of every Elan template (state · lock · warm pool). One JSON file per template under the world's
// ledger root, every change under one O_EXCL file lock (src/kit/tick-lock). The lock rule (RFC §10 «동시성»): one ACTIVE instance
// per template ∧ area; the pool rule: at most `max_active` active per template · at most `max_warm` dormant-warm per template.
// States: active → done | failed (the work verdict) → dormant (warm · process 0 · its id, memory and area kept) | retired.
// An active row whose last tick is older than the template's wall budget is an orphan (its holder died) — the next claim retires it.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { acquireTickLock } from '../../kit/tick-lock/index.js';

export type ElanState = 'active' | 'done' | 'failed' | 'dormant' | 'retired';
export interface ElanRow {
  readonly id: string;
  readonly template: string;
  readonly area: string;
  state: ElanState;
  /** +1 on every wake (a warm reuse is a new generation of the same instance). */
  generation: number;
  goal: string;
  owner: string;
  parent: string | null;
  holder: string | null;
  claimedAt: string;
  lastTickAt: string;
  endedAt: string | null;
  warmUntil: string | null;
  stopRequested: string | null;
  /** Notes for the Elan from any surface (els tab · telegram · desktop · CLI · a supervisor) — drained by its next tick (ELAN-V5 S12.c). */
  inbox?: { at: string; from: string; text: string }[];
  reason: string | null;
  weight: string | null;
  steps: number;
}

export type ElanClaim =
  | { readonly ok: true; readonly row: ElanRow; readonly warm: boolean; readonly orphansRetired: readonly string[] }
  | { readonly ok: false; readonly refused: 'locked' | 'pool-full' | 'busy'; readonly detail: string };

export interface ElanLedger {
  claim(input: { template: string; area: string; goal: string; owner: string; parent: string | null; holder: string; maxActive: number; staleMs: number; reuse: string | null }): ElanClaim;
  update(id: string, holder: string, patch: Partial<Pick<ElanRow, 'lastTickAt' | 'steps' | 'weight' | 'reason'>>): ElanRow | null;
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

export function createElanLedger(root: string, now: () => Date): ElanLedger {
  mkdirSync(root, { recursive: true });
  const fileOf = (template: string) => join(root, `${template}.json`);
  const read = (template: string): ElanRow[] => {
    const f = fileOf(template);
    if (!existsSync(f)) return [];
    try { const v = JSON.parse(readFileSync(f, 'utf8')) as { rows?: ElanRow[] }; return Array.isArray(v.rows) ? v.rows : []; } catch { return []; }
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
        for (const row of rows) if (row.state === 'active' && t.getTime() - Date.parse(row.lastTickAt) > input.staleMs) {
          row.state = 'retired'; row.reason = `orphan: no tick since ${row.lastTickAt}`; row.endedAt = nowIso; row.holder = null; orphans.push(row.id);
        }
        for (const row of rows) if (row.state === 'dormant' && row.warmUntil && Date.parse(row.warmUntil) <= t.getTime()) { row.state = 'retired'; row.reason = 'warm ttl'; }
        const holder = rows.find(x => x.state === 'active' && x.area === input.area);
        if (holder) return { rows: orphans.length ? rows : null, out: { ok: false, refused: 'locked', detail: `${holder.id} is active on this area (one active per area)` } };
        const active = rows.filter(x => x.state === 'active').length;
        if (active >= input.maxActive) return { rows: orphans.length ? rows : null, out: { ok: false, refused: 'pool-full', detail: `${active} active ≥ max_active ${input.maxActive}` } };
        const warm = rows.filter(x => x.state === 'dormant' && x.area === input.area && (input.reuse === null || x.id === input.reuse))
          .sort((a, b) => (b.endedAt ?? '').localeCompare(a.endedAt ?? ''))[0];
        if (input.reuse !== null && !warm) return { rows: orphans.length ? rows : null, out: { ok: false, refused: 'locked', detail: `${input.reuse} is not dormant on this area` } };
        const base = { state: 'active' as const, goal: input.goal, owner: input.owner, parent: input.parent, holder: input.holder, claimedAt: nowIso, lastTickAt: nowIso,
          endedAt: null, warmUntil: null, stopRequested: null, reason: null, weight: null, steps: 0 };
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
    update(id, holder, patch) {
      const r = locked(templateOf(id), (rows) => {
        const row = rows.find(x => x.id === id && x.holder === holder && x.state === 'active');
        if (!row) return { rows: null, out: null };
        Object.assign(row, patch);
        return { rows, out: { ...row } };
      });
      return busy(r) ? null : r;
    },
    end(id, holder, verdict, reason, warmMin, maxWarm) {
      const r = locked(templateOf(id), (rows) => {
        const row = rows.find(x => x.id === id && x.holder === holder && x.state === 'active');
        if (!row) return { rows: null, out: null };
        const t = now();
        row.endedAt = t.toISOString(); row.reason = reason ?? verdict; row.holder = null;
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
