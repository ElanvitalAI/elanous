// kit/homeostasis/ledger — the file side of the contract: fact reads (E2 «unmeasured» is a result, never an exception), the
// homeostasis heartbeat, the duty facts ledger, the deduped card door. Everything lives under <stateRoot>/homeostasis/.
//
// 세 얼굴: 관측 = heartbeats/<id>.json (status ⊕ duties ⊕ vitals — not just «alive») ⊕ facts.jsonl (duty:late · duty:ok ·
//          duty:unmeasured · inner:stale …) ⊕ cards.json (dedupe keys) / 판단 근거 = judge.ts / 수복과 인계 = the rows are append-only.
import { createHash } from 'node:crypto';
import { appendFileSync, closeSync, existsSync, fstatSync, mkdirSync, openSync, readFileSync, readSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { FactRead, DutyRow, VitalRow } from './judge.js';
import { observePath, type Observe } from './spec.js';

export const homeoRoot = (stateRoot: string): string => join(stateRoot, 'homeostasis');
export const heartbeatPath = (stateRoot: string, id: string): string => join(homeoRoot(stateRoot), 'heartbeats', `${id}.json`);
export const factsPath = (stateRoot: string): string => join(homeoRoot(stateRoot), 'facts.jsonl');

export function writeJsonAtomic(p: string, v: unknown): void {
  mkdirSync(dirname(p), { recursive: true });
  const t = `${p}.tmp-${process.pid}-${Math.random().toString(36).slice(2)}`; writeFileSync(t, `${JSON.stringify(v)}\n`); renameSync(t, p);
}
export function readJson<T>(p: string): T | null { try { return JSON.parse(readFileSync(p, 'utf8')) as T; } catch { return null; } }
export function appendJsonl(p: string, row: unknown): void { mkdirSync(dirname(p), { recursive: true }); appendFileSync(p, `${JSON.stringify(row)}\n`); }

const getPath = (o: unknown, path: string): unknown => path.split('.').reduce<unknown>((a, k) => (a && typeof a === 'object' ? (a as Record<string, unknown>)[k] : undefined), o);
const toMs = (v: unknown): number | null => {
  if (typeof v === 'number' && Number.isFinite(v)) return v > 1e12 ? v : v * 1000;
  if (typeof v === 'string') { const t = Date.parse(v); return Number.isFinite(t) ? t : null; }
  return null;
};
const matches = (row: Record<string, unknown>, where: Readonly<Record<string, string>>): boolean =>
  Object.entries(where).every(([k, want]) => { const v = getPath(row, k); const s = v === undefined || v === null ? '' : String(v); return want.endsWith('*') ? s.startsWith(want.slice(0, -1)) : s === want; });

function tail(p: string, bytes: number): string {
  const size = statSync(p).size; const n = Math.min(size, bytes);
  const fd = openSync(p, 'r'); try { const b = Buffer.alloc(n); readSync(fd, b, 0, n, size - n); return b.toString('utf8'); } finally { closeSync(fd); }
}

/** Read one observe fact. Missing / unparsable / future (beyond skew tolerance) → atMs null with the reason. Never throws. */
export function readFact(o: Observe, stateRoot: string, home: string, nowMs: number, skewToleranceMin: number): FactRead {
  const p = observePath(o.file, stateRoot, home);
  let atMs: number | null = null;
  try {
    if (o.kind === 'queue') {
      // must-fix 4: an overdue prescription is a DEADLINE fact — late the moment it passes (judgeDuty adds no SLA on top) · none
      // overdue = in SLA now · a missing / unreadable ledger = unmeasured (must-fix 3)
      const q = readQueue(o, stateRoot, home, nowMs);
      if (q.why !== 'ok') return { atMs: null, why: q.why };
      return q.oldestOverdueMs === null ? { atMs: nowMs, why: 'ok' } : { atMs: q.oldestOverdueMs, why: 'ok', due: true };
    }
    if (!existsSync(p)) return { atMs: null, why: 'missing' };
    if (o.kind === 'mtime') atMs = statSync(p).mtimeMs;
    else if (o.kind === 'json') { atMs = toMs(getPath(JSON.parse(readFileSync(p, 'utf8')) as unknown, o.path)); if (atMs === null) return { atMs: null, why: 'unparsable' }; }
    else {
      const lines = tail(p, o.tailBytes).split('\n');
      for (let i = lines.length - 1; i >= 0; i--) {
        const l = lines[i]!.trim(); if (!l) continue;
        let row: unknown; try { row = JSON.parse(l); } catch { continue; }
        if (row && typeof row === 'object' && matches(row as Record<string, unknown>, o.where)) { atMs = toMs(getPath(row, o.at)); if (atMs !== null) break; }
      }
      if (atMs === null) return { atMs: null, why: 'missing' };
    }
  } catch { return { atMs: null, why: 'unparsable' }; }
  if (atMs - nowMs > skewToleranceMin * 60_000) return { atMs: null, why: 'skew' };
  return { atMs, why: 'ok' };
}

/** A prescription queue (대표 08:50): every row whose id has no consumed row · its deadline · the oldest overdue deadline.
 *  `why` ≠ ok = unmeasured (review #42826 must-fix 3): a missing or unreadable prescription ledger is NOT an empty queue. A missing
 *  consumed ledger is the natural «nothing consumed yet»; one that exists but cannot be read is unmeasured too.
 *  Both ledgers are folded in FULL (must-fix 5): a per-queue index (<homeostasis>/queue-index/) keeps one byte cursor per ledger and
 *  the compacted effective state (the newest open row per id · the consumed ids), so a pass reads only the bytes appended since the
 *  last one; a truncated or replaced ledger (size below the cursor · another inode) is re-folded from byte 0. */
export interface QueueRead { readonly why: 'ok' | 'missing' | 'unparsable'; readonly open: Array<Record<string, unknown>>; readonly oldestOverdueMs: number | null }
/** A byte cursor ⊕ the sha1 of every byte before it (proves the folded prefix is still exactly the bytes that were folded). */
interface QueueCursor { readonly ino: number; readonly off: number; readonly prefixSha: string }
/** On disk: entry lists (ids are arbitrary strings — `constructor` · `__proto__` — so they never become object keys); in memory: Maps. */
interface QueueIndex { v: 4; file: QueueCursor | null; consumed: QueueCursor | null; newest: Array<[string, Record<string, unknown> | null]>; done: string[] }
export const queueIndexPath = (stateRoot: string, file: string, consumed: string, id: string): string =>
  join(homeoRoot(stateRoot), 'queue-index', `${createHash('sha1').update(`${file}\0${consumed}\0${id}`).digest('hex').slice(0, 24)}.json`);

/** Read size of one fold step (memory bound of a pass · not a policy number). */
const FOLD_CHUNK = 1 << 20;
function readAt(fd: number, from: number, len: number): Buffer {
  const buf = Buffer.alloc(Math.max(0, len)); let got = 0;
  while (got < buf.length) { const n = readSync(fd, buf, got, buf.length - got, from + got); if (n <= 0) break; got += n; }
  return buf.subarray(0, got);
}
/** Fold every complete line of `p` after `cur` (a trailing partial line waits for its newline) · returns the advanced cursor.
 *  The cursor is proved against the OPENED file (fstat ⊕ one sequential read of this fd — never a separate stat of the path): the
 *  same inode, not shorter, and the sha1 of the WHOLE folded prefix unchanged. Any rewrite of already-folded bytes (rotation ·
 *  copy-truncate that regrew · an edited middle row) calls `onReset` and folds from byte 0. Only the appended bytes are PARSED —
 *  the prefix is hashed, not re-folded, so a pass stays light (one read ⊕ a hash, no JSON of old rows, no state rebuild). */
function foldFrom(p: string, cur: QueueCursor | null, onReset: () => void, onRow: (row: Record<string, unknown>) => void): QueueCursor {
  const fd = openSync(p, 'r');
  try {
    const st = fstatSync(fd);
    // the prefix proof streams through the hash (bounded memory · never one buffer of the whole ledger) and the hash state carries
    // on over the appended complete lines — the new cursor's prefixSha costs no second pass
    let h = createHash('sha1');
    let keep = !!cur && cur.ino === st.ino && typeof cur.prefixSha === 'string' && st.size >= cur.off;
    if (keep) {
      for (let pos = 0; pos < cur!.off;) { const c = readAt(fd, pos, Math.min(FOLD_CHUNK, cur!.off - pos)); if (!c.length) break; h.update(c); pos += c.length; }
      keep = h.copy().digest('hex') === cur!.prefixSha;
    }
    if (!keep) { onReset(); h = createHash('sha1'); }
    let pos = keep ? cur!.off : 0; let off = pos; let carry = Buffer.alloc(0);
    while (pos < st.size) {
      const chunk = readAt(fd, pos, Math.min(FOLD_CHUNK, st.size - pos)); if (!chunk.length) break; pos += chunk.length;
      const buf = carry.length ? Buffer.concat([carry, chunk]) : chunk;
      const last = buf.lastIndexOf(0x0a);
      if (last < 0) { carry = Buffer.from(buf); continue; }                    // a line longer than the chunk keeps growing
      const complete = buf.subarray(0, last + 1);
      for (const l of complete.toString('utf8').split('\n')) {
        if (!l.trim()) continue;
        // a malformed COMPLETE row makes the ledger unreadable (unmeasured · nothing executed) — skipping it could hide an open
        // prescription or a consumption and re-execute it; the cursor stays where it was until the ledger is repaired
        const v = JSON.parse(l) as unknown;
        if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error(`${p}: row is not an object`);
        onRow(v as Record<string, unknown>);
      }
      h.update(complete); off += complete.length; carry = Buffer.from(buf.subarray(last + 1));   // a trailing partial line waits
    }
    return { ino: st.ino, off, prefixSha: h.digest('hex') };
  } finally { closeSync(fd); }
}

export function readQueue(o: Extract<Observe, { kind: 'queue' }>, stateRoot: string, home: string, nowMs: number): QueueRead {
  const none = (why: QueueRead['why']): QueueRead => ({ why, open: [], oldestOverdueMs: null });
  const file = observePath(o.file, stateRoot, home); const consumed = observePath(o.consumed, stateRoot, home);
  try { statSync(file); } catch (e) { return none((e as NodeJS.ErrnoException).code === 'ENOENT' ? 'missing' : 'unparsable'); }
  const ixPath = queueIndexPath(stateRoot, file, consumed, o.id);
  const prev = readJson<QueueIndex>(ixPath);
  const ok = !!prev && prev.v === 4 && Array.isArray(prev.newest) && Array.isArray(prev.done);
  let fileCur = ok ? prev!.file : null; let consumedCur = ok ? prev!.consumed : null;
  let newest = new Map<string, Record<string, unknown> | null>(ok ? prev!.newest : []);
  let done = new Set<string>(ok ? prev!.done : []);
  const idOf = (r: Record<string, unknown>): string => String(getPath(r, o.id) ?? '');
  try {
    // the auditor's ledger is append-only (open → verified | escalated per finding): the newest row per id speaks · only `open` (or
    // a row without a state) is the consumer's work — a closed newest row stays as null (its id is known, its row is not kept)
    fileCur = foldFrom(file, fileCur, () => { newest = new Map(); }, r => { const id = idOf(r); if (id) newest.set(id, r.state === undefined || r.state === 'open' ? r : null); });
    // only a consumed ledger that does not EXIST (ENOENT) means «nothing consumed yet» — any other error (permission · I/O) is
    // unreadable → unmeasured, never a re-execution of every prescription
    let consumedExists = true;
    try { statSync(consumed); } catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') consumedExists = false; else throw e; }
    if (consumedExists) {
      consumedCur = foldFrom(consumed, consumedCur, () => { done = new Set(); }, r => { const id = idOf(r); if (id) done.add(id); });
    } else { consumedCur = null; done = new Set(); }
  } catch { return none('unparsable'); }
  const ix: QueueIndex = { v: 4, file: fileCur, consumed: consumedCur, newest: [...newest], done: [...done] };
  try { writeJsonAtomic(ixPath, ix); } catch { /* the index is a cache — the next pass re-folds what this one could not keep */ }
  const open = [...newest].filter(([id, r]) => r !== null && !done.has(id)).map(([, r]) => r!);
  const overdue = open.map(r => toMs(getPath(r, o.deadline))).filter((t): t is number => t !== null && t <= nowMs);
  return { why: 'ok', open, oldestOverdueMs: overdue.length ? overdue.reduce((a, b) => (b < a ? b : a)) : null }; // no spread — a large queue never hits the argument limit
}

export type HomeoStatus = 'ok' | 'healing' | 'late' | 'unmeasured' | 'slow';
/** The homeostasis heartbeat — duty status, not just «alive» (대표 08:31). */
export interface Heartbeat {
  readonly schema: 'homeostasis.heartbeat/1';
  readonly agent: string; readonly at: string; readonly pid: number; readonly seq: number; readonly startedAt: string;
  readonly build?: string;
  readonly status: HomeoStatus;
  readonly duties: readonly DutyRow[];
  readonly vitals: readonly VitalRow[];
  readonly healed: { readonly action: string | null; readonly line: string | null; readonly at: string | null };
  readonly restarts: number; readonly restartsExhausted: boolean;
}
export function statusOf(duties: readonly DutyRow[], vitals: readonly VitalRow[], acted: boolean): HomeoStatus {
  if (duties.some(d => d.state === 'late')) return acted ? 'healing' : 'late';
  if (acted || vitals.some(v => v.state === 'high')) return 'healing';
  if (duties.some(d => d.state === 'slow')) return 'slow';
  if (duties.length && duties.every(d => d.state === 'unmeasured')) return 'unmeasured';
  return 'ok';
}

/** Append duty-state transition facts (duty:late · duty:ok · duty:slow · duty:unmeasured) — only when the state changed. */
export function emitDutyFacts(stateRoot: string, agent: string, by: string, prev: ReadonlyArray<Pick<DutyRow, 'id' | 'state'>>, rows: readonly DutyRow[], at: string): number {
  let n = 0;
  for (const r of rows) {
    if (prev.find(p => p.id === r.id)?.state === r.state) continue;
    appendJsonl(factsPath(stateRoot), { fact: `duty:${r.state}`, agent, duty: r.id, lagMin: r.lagMin, maxLagMin: r.maxLagMin, why: r.why, by, at }); n++;
  }
  return n;
}

/** The deduped card door: one send per key per repeat window (a node left alone still sends exactly one · E5). */
export function cardDue(stateRoot: string, key: string, repeatMin: number, now: Date): boolean {
  const p = join(homeoRoot(stateRoot), 'cards.json');
  const seen = readJson<Record<string, string>>(p) ?? {};
  const last = seen[key];
  if (last && now.getTime() - Date.parse(last) < repeatMin * 60_000) return false;
  seen[key] = now.toISOString(); writeJsonAtomic(p, seen); return true;
}

/** 대표 11:41 KPI over the findings ledger: findings whose id has a numerator row (healed · human=false) / findings with a denominator
 *  row (opened) · null = no finding yet (never «100%» of nothing). */
export function selfHealedRatio(rows: ReadonlyArray<Record<string, unknown>>, k: Pick<import('./spec.js').KpiSpec, 'numerator' | 'denominator'>): { ratio: number | null; healed: number; findings: number; escalated: number } {
  const hit = (r: Record<string, unknown>, m: Readonly<Record<string, string | boolean>>) => Object.entries(m).every(([f, v]) => r[f] === v);
  const opened = new Set<string>(); const healed = new Set<string>(); const escalated = new Set<string>();
  for (const r of rows) {
    const id = typeof r.id === 'string' ? r.id : null; if (!id) continue;
    if (hit(r, k.denominator)) opened.add(id);
    if (r.event === 'escalated') escalated.add(id);
    if (hit(r, k.numerator)) healed.add(id);
  }
  const ok = [...healed].filter(id => opened.has(id) && !escalated.has(id)).length;
  return { ratio: opened.size ? ok / opened.size : null, healed: ok, findings: opened.size, escalated: [...escalated].filter(id => opened.has(id)).length };
}
