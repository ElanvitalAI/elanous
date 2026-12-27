// fed-state — one federation state ledger (SIGNAL-STATE-NOT-MAIL · 대표 11-25 20:4x).
//
// S: the same facts (lands, cell states, hand idle/busy, mail flow, steward wakes) lived in mail, cards,
//    the board, logs and ad-hoc scripts — every count disagreed.
// C: «OP inbound/h» and «% OP turns opened by mail» could not even be measured.
// A: append-only typed facts under the resolver state root (`<stateRoot>/fed-state/facts.jsonl`);
//    every writer is fail-open (a ledger fault never breaks mail, checklist or work), one reader (kpi.ts).
//
// FED-FACTS-WINDOW-READ — `readFacts(since)` must not slurp the monolith (184MB observed · `eln fed kpi`
// every wake). New rows also land in a UTC day segment (`facts.jsonl.d/YYYY-MM-DD.jsonl`). A windowed
// read reverse-tails the legacy prefix (bytes before the first segmented write) and the day files that
// overlap [since, until). Hand and work:empty rows older than the KPI carry window live in `facts.jsonl.hands.jsonl`
// (one index build, then append-only) so idle state still crosses the window edge.
import { appendFileSync, closeSync, existsSync, fstatSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { dirname, join } from 'node:path';
import factPolicy from '../../graphs/policies/fed-facts.yaml';
import { elanousStateRoot } from '../autopilot/state-paths.js';

export const FACT_TYPES = ['land', 'green', 'cell', 'hand', 'judge', 'slot', 'mail', 'turn', 'beat', 'phase', 'steward', 'work', 'hold', 'decision', 'board'] as const;
export type FactType = typeof FACT_TYPES[number];

export interface Fact {
  officeJob?: import('./office-kpi.js').OfficeJobReceipt;
  /** Optional terminal capsule evidence port; producer integration remains with capsule harvest. */
  capsule?: import('./capsule-kpi.js').CapsuleKpiEvidence;
  ts: string;            // ISO
  type: FactType;
  seat?: string;
  cell?: string;
  /** land: pr · cell: claim|block|release|green · hand: idle|busy · mail: post|ack · turn: mail|other ·
   *  steward: wake|reclaim · work: claimed|empty|block · slot: pregate|land · judge: enqueue|verdict · phase: burst|rhythm ·
   *  cell: assign|veto|reassign (FED-FACT-OP-ACTIONS) · decision: resolve|reject|escalate|raise|propose|decide|record ·
   *  board: flip (CURRENT-RELEASE-ONE-SOURCE · from → to) */
  state?: string;
  from?: string;
  to?: string;
  kind?: string;
  /** hand idle: is READY work waiting for this hand? */
  workReady?: boolean;
  /** IDLE-WITH-WORK-CLAIM-FOR — hand idle: background tasks (capsules · agents) still running in its session (> 0 = not idle-with-work). */
  background?: number;
  ref?: string;
  source?: string;       // writer id (msg-store · checklist · work-next · steward · cli · backfill:<src>)
  /** FED-FACT-ATTRIBUTION — who decided this state change (the judge, the HOLD writer) · who did the work it closes
   *  (the cell owner) · who supervises the decider (the L0 seat of a loop agent). `fed eval` 성과 reads these. */
  decidedBy?: string;
  doneBy?: string;
  supervisedBy?: string;
  /** HAND-POOL-LEDGER-SCALE — the usage fields of a hand's work event (work: claimed … done) and of the pool's own rows
   *  (hand: opened · first-turn-failed · closed · demand · incident): who lent the hand (the cell's coordinator), what ran it,
   *  what it cost, how the cell ended, and the demand DSP measured (ready cells · idle hands · live hands). */
  coordinator?: string;
  runtime?: string;
  model?: string;
  costUsd?: number;
  /** HAND-BUDGET-PER-PROVIDER-COST — hand/opened (source hand-pool): the provider the seat door launched the hand on. */
  provider?: string;
  result?: string;
  ready?: number;
  waitMinutes?: readonly number[];
  idle?: number;
  hands?: number;
  /** HAND-DONE-AUTO-REPORT — hand/done (source pregate): the kept pregate receipt (lane dir or receipt.json). */
  receipt?: string;
  /** LAND-AUTHOR-ATTRIBUTION — structured commit/PR fingerprint preserved on land facts. */
  run?: string;
  host?: string;
  authorBucket?: string;
  attributionWarning?: string;
  mixedAuthors?: readonly string[];
}

export function fedStatePath(root: string = elanousStateRoot()): string { return join(root, 'fed-state', 'facts.jsonl'); }

export function isFactType(t: string): t is FactType { return (FACT_TYPES as readonly string[]).includes(t); }

/** UTC day segment beside the monolith. `facts.jsonl` → `facts.jsonl.d/YYYY-MM-DD.jsonl`. */
export function factSegmentPath(ledgerPath: string, ts: string): string {
  return join(`${ledgerPath}.d`, `${ts.slice(0, 10)}.jsonl`);
}

export function handSidecarPath(ledgerPath: string): string { return `${ledgerPath}.hands.jsonl`; }

/** How far `eln fed kpi` looks back for hand state that crosses the window edge, without re-reading the monolith. */
const { carry_hours } = factPolicy as { carry_hours: number };
if (!Number.isSafeInteger(carry_hours) || carry_hours <= 0) throw new Error('fed-facts.yaml requires positive integer carry_hours');
export const FACT_WINDOW_CARRY_MS = carry_hours * 3_600_000;

const TAIL_CHUNK = 256 * 1024;

function segOffsetFile(ledgerPath: string): string { return `${ledgerPath}.seg-offset`; }
function handIndexReady(ledgerPath: string): string { return `${ledgerPath}.hands-v2.ready`; }

function fileSize(path: string): number {
  const fd = openSync(path, 'r');
  try { return fstatSync(fd).size; } finally { closeSync(fd); }
}

/** Append one fact. Fail-open: returns false (never throws) on any fault. */
export function recordFact(fact: Omit<Fact, 'ts'> & { ts?: string }, path?: string): boolean {
  try {
    if (process.env.ELANOUS_FED_STATE_OFF === '1') return false;
    // unit tests never touch the real ledger unless they pass an explicit path.
    if (!path && process.env.NODE_ENV === 'test' && !process.env.ELANOUS_FED_STATE_IN_TEST) return false;
    const p = path ?? fedStatePath();
    mkdirSync(dirname(p), { recursive: true });
    const row: Fact = { ...fact, ts: fact.ts ?? new Date().toISOString() } as Fact;
    const line = JSON.stringify(row) + '\n';
    appendFileSync(p, line);
    noteSegment(p, line, row.ts);
    noteHand(p, line, row);
    return true;
  } catch { return false; }
}

function noteSegment(ledgerPath: string, line: string, ts: string): void {
  const day = ts.slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return;
  const marker = segOffsetFile(ledgerPath);
  if (!existsSync(marker)) {
    let size = 0;
    try { if (existsSync(ledgerPath)) size = fileSize(ledgerPath); } catch { size = 0; }
    // The line just appended is not legacy. The offset is the monolith size before it.
    try { writeFileSync(marker, String(Math.max(0, size - Buffer.byteLength(line)))); } catch { /* a later write retries */ }
  }
  const seg = factSegmentPath(ledgerPath, ts);
  mkdirSync(dirname(seg), { recursive: true });
  appendFileSync(seg, line);
}

function isHandState(row: Fact): boolean {
  return row.type === 'hand' || (row.type === 'work' && row.state === 'empty');
}

function noteHand(ledgerPath: string, line: string, row: Fact): void {
  if (!isHandState(row) || !row.seat) return;
  try { appendFileSync(handSidecarPath(ledgerPath), line); } catch { /* fail-open */ }
}

export interface FactRead { facts: Fact[]; skipped: number; bytesRead: number }

/** Read facts with ts in [since, until). Malformed lines are skipped (counted in `skipped`).
 *  With `since`, never slurps the monolith: day segments ⊕ a reverse tail of the legacy prefix. */
export function readFacts(opts: { since?: Date; until?: Date; path?: string; only?: FactFilter } = {}): FactRead {
  const p = opts.path ?? fedStatePath();
  const untilMs = opts.until?.getTime() ?? Infinity;
  if (opts.only && !opts.since) return readFactsOnly(p, opts.only, untilMs);
  if (opts.since) return readFactsWindow(p, opts.since.getTime(), untilMs);
  if (!existsSync(p)) return { facts: [], skipped: 0, bytesRead: 0 };
  const text = readFileSync(p, 'utf8');
  const parsed = parseLines(text.split('\n'), Buffer.byteLength(text));
  if (!opts.until) return parsed;
  return { ...parsed, facts: parsed.facts.filter(f => Date.parse(f.ts) < untilMs) };
}

const FILTER_CHUNK = 4 << 20;
/** Which rows a whole-history reader uses. `states` empty = every state of those types. */
export interface FactFilter { readonly types: readonly FactType[]; readonly states?: readonly string[] }

/** WORK-NEXT-LIGHT: the whole history, but only the rows the caller uses are parsed, one chunk of text at a time. 12-22: the ledger was
 *  257 MB and 927k rows (mail 352k), and one `eln work next` held 2.2 GB to use a few thousand of them. Same rows, same order as
 *  `readFacts()` filtered by the caller; `skipped` counts only the rows this read looked at. */
function readFactsOnly(ledgerPath: string, only: FactFilter, untilMs: number): FactRead {
  if (!existsSync(ledgerPath)) return { facts: [], skipped: 0, bytesRead: 0 };
  // the narrower field finds the rows as bytes; only a hit becomes text (recordFact, the one writer, puts no space after the colon)
  const [key, values] = only.states?.length ? ['state', only.states] as const : ['type', only.types] as const;
  const needles = values.map(v => Buffer.from(`"${key}":"${v}"`));
  const lines: string[] = [];
  let bytesRead = 0;
  const fd = openSync(ledgerPath, 'r');
  try {
    const size = fstatSync(fd).size;
    let buf = Buffer.allocUnsafe(Math.min(FILTER_CHUNK, size));
    let kept = 0; // bytes of the unfinished last row, carried to the front of the buffer
    for (let at = 0; at < size;) {
      if (kept === buf.length) buf = Buffer.concat([buf], buf.length * 2); // one row longer than the buffer
      const n = readSync(fd, buf, kept, Math.min(buf.length - kept, size - at), at);
      if (n <= 0) break;
      at += n; bytesRead += n;
      const have = buf.subarray(0, kept + n);
      const cut = at >= size ? have.length : have.lastIndexOf(10) + 1;
      const rows = have.subarray(0, cut);
      const starts = new Map<number, number>();
      for (const needle of needles) for (let i = rows.indexOf(needle); i >= 0;) {
        const from = rows.lastIndexOf(10, i) + 1;
        const end = rows.indexOf(10, i);
        const to = end < 0 ? rows.length : end;
        starts.set(from, to);
        i = rows.indexOf(needle, to);
      }
      for (const [from, to] of [...starts].sort((x, y) => x[0] - y[0])) lines.push(rows.toString('utf8', from, to));
      kept = have.length - cut;
      buf.copyWithin(0, cut, cut + kept);
    }
  } finally { closeSync(fd); }
  const read = parseLines(lines, bytesRead);
  // the byte test may also hit a quoted value inside another field: the parsed row decides
  return { ...read, facts: read.facts.filter(f => only.types.includes(f.type) && (!only.states?.length || only.states.includes(f.state ?? '')) && (untilMs === Infinity || Date.parse(f.ts) < untilMs)) };
}

function readFactsWindow(ledgerPath: string, sinceMs: number, untilMs: number): FactRead {
  // The offset separates legacy and segmented writes. Identical rows are independent events.
  const lines: string[] = [];
  let bytesRead = 0;
  const take = (got: { lines: string[]; bytesRead: number }) => {
    bytesRead += got.bytesRead;
    for (const line of got.lines) lines.push(line);
  };
  const marker = segOffsetFile(ledgerPath);
  if (existsSync(marker)) {
    const offset = Number(readFileSync(marker, 'utf8'));
    if (Number.isFinite(offset) && offset > 0 && existsSync(ledgerPath)) take(readWindowLines(ledgerPath, sinceMs, untilMs, offset));
    takeSegments(ledgerPath, sinceMs, untilMs, take);
  } else if (existsSync(ledgerPath)) {
    take(readWindowLines(ledgerPath, sinceMs, untilMs));
  } else {
    takeSegments(ledgerPath, sinceMs, untilMs, take);
  }
  return parseLines(lines, bytesRead);
}

function takeSegments(ledgerPath: string, sinceMs: number, untilMs: number, take: (got: { lines: string[]; bytesRead: number }) => void): void {
  const dir = `${ledgerPath}.d`;
  if (!existsSync(dir)) return;
  const lo = new Date(sinceMs).toISOString().slice(0, 10);
  const hi = Number.isFinite(untilMs) ? new Date(Math.max(0, untilMs - 1)).toISOString().slice(0, 10) : '9999-99-99';
  let names: string[] = [];
  try { names = readdirSync(dir); } catch { return; }
  for (const name of names) {
    if (!name.endsWith('.jsonl')) continue;
    const day = name.slice(0, 10);
    if (day < lo || day > hi) continue;
    // A day file is the bound. Read it whole (out-of-order backfill in that day must not hide the window).
    // Above 8MB, reverse-tail — still far under a monolith slurp, and still under the 1s kpi budget.
    const seg = join(dir, name);
    const size = fileSize(seg);
    if (size <= 8 * 1024 * 1024) {
      const text = readFileSync(seg, 'utf8');
      const lines = text.split('\n').filter(line => {
        if (!line.trim()) return false;
        const t = tsOf(line);
        return !Number.isFinite(t) || (t >= sinceMs && t < untilMs);
      });
      take({ lines, bytesRead: Buffer.byteLength(text) });
    } else take(readWindowLines(seg, sinceMs, untilMs));
  }
}

/** Reverse tail. Stops at the first line older than `since` (append order is time order on the legacy prefix
 *  and on a day segment). `endByte` limits the scan to the legacy prefix so a later backfill at EOF cannot hide the window. */
function readWindowLines(path: string, sinceMs: number, untilMs: number, endByte?: number): { lines: string[]; bytesRead: number } {
  if (!existsSync(path)) return { lines: [], bytesRead: 0 };
  const fd = openSync(path, 'r');
  try {
    const size = Math.min(fstatSync(fd).size, endByte ?? Number.POSITIVE_INFINITY);
    if (!(size > 0)) return { lines: [], bytesRead: 0 };
    let pos = size;
    let remainder = '';
    let bytesRead = 0;
    const kept: string[] = [];
    let stop = false;
    while (pos > 0 && !stop) {
      const len = Math.min(TAIL_CHUNK, pos);
      pos -= len;
      const buf = Buffer.alloc(len);
      readSync(fd, buf, 0, len, pos);
      bytesRead += len;
      const parts = (buf.toString('utf8') + remainder).split('\n');
      remainder = pos > 0 ? (parts.shift() ?? '') : '';
      for (let i = parts.length - 1; i >= 0; i--) {
        const line = parts[i] ?? '';
        if (!line.trim()) continue;
        const t = tsOf(line);
        if (Number.isFinite(t) && t < sinceMs) { stop = true; break; }
        if (!Number.isFinite(t) || t < untilMs) kept.push(line);
      }
    }
    kept.reverse();
    return { lines: kept, bytesRead };
  } finally { closeSync(fd); }
}

function tsOf(line: string): number {
  const m = /"ts":"([^"]+)"/.exec(line);
  return m ? Date.parse(m[1]!) : NaN;
}

function parseLines(lines: readonly string[], bytesRead: number): FactRead {
  const facts: Fact[] = [];
  let skipped = 0;
  for (const line of lines) {
    if (!line.trim()) continue;
    try {
      const f = JSON.parse(line) as Fact;
      const t = Date.parse(f.ts);
      if (!Number.isFinite(t) || !isFactType(String(f.type))) { skipped++; continue; }
      facts.push(f);
    } catch { skipped++; }
  }
  return { facts, skipped, bytesRead };
}

/** Keep the latest hand and latest work:empty independently so idleWithWorkHands can compare their timestamps. */
export function readHandFactsBefore(path: string | undefined, beforeMs: number, endMs: number, buildIndex = false): Fact[] {
  const p = path ?? fedStatePath();
  if (buildIndex) return indexedHandFactsBefore(p, beforeMs, endMs);
  const hp = handSidecarPath(p);
  if (!existsSync(hp)) return [];
  const text = readFileSync(hp, 'utf8');
  const { facts } = parseLines(text.split('\n'), Buffer.byteLength(text));
  const latest = new Map<string, Fact>();
  for (const f of facts) {
    if (!isHandState(f) || !f.seat) continue;
    const t = Date.parse(f.ts);
    if (!Number.isFinite(t) || t >= endMs || t >= beforeMs) continue;
    const key = `${f.type}:${f.seat}`;
    const prev = latest.get(key);
    if (!prev || Date.parse(prev.ts) <= t) latest.set(key, f);
  }
  return [...latest.values()];
}

// A disposable per-ledger index. Retain all hand-state events because callers may ask
// for different historical cutoffs; a single latest row would lose earlier answers.
function indexedHandFactsBefore(path: string, beforeMs: number, endMs: number): Fact[] {
  let fd: number;
  try { fd = openSync(path, 'r'); } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw e;
  }
  try {
    const stat = fstatSync(fd);
    const cachePath = `${path}.hand-state-cache.json`;
    let cache: { version: number; dev: number; ino: number; offset: number; rows: Fact[] } =
      { version: 1, dev: stat.dev, ino: stat.ino, offset: 0, rows: [] };
    try {
      const saved = JSON.parse(readFileSync(cachePath, 'utf8'));
      if (saved.version === 1 && saved.dev === stat.dev && saved.ino === stat.ino &&
          Number.isSafeInteger(saved.offset) && saved.offset >= 0 && saved.offset <= stat.size && Array.isArray(saved.rows)) cache = saved;
    } catch { /* rebuild */ }
    const rows = [...cache.rows];
    let pending = Buffer.alloc(0);
    let at = cache.offset;
    const buf = Buffer.alloc(256 * 1024);
    const take = (line: string, into: Fact[]) => {
      try {
        const f = JSON.parse(line) as Fact;
        if (isHandState(f) && f.seat && Number.isFinite(Date.parse(f.ts))) into.push(f);
      } catch { /* malformed */ }
    };
    while (at < stat.size) {
      const n = readSync(fd, buf, 0, Math.min(buf.length, stat.size - at), at);
      if (!n) throw new Error('short ledger read');
      at += n;
      pending = Buffer.concat([pending, buf.subarray(0, n)]);
      const cut = pending.lastIndexOf(10);
      if (cut >= 0) {
        for (const line of pending.subarray(0, cut).toString('utf8').split('\n')) take(line, rows);
        pending = pending.subarray(cut + 1);
      }
    }
    const next = { version: 1, dev: stat.dev, ino: stat.ino, offset: at - pending.length, rows };
    const tmp = `${cachePath}.${process.pid}.${randomUUID()}.tmp`;
    try { writeFileSync(tmp, JSON.stringify(next)); renameSync(tmp, cachePath); }
    catch { try { unlinkSync(tmp); } catch { /* best effort */ } }
    if (pending.length) take(pending.toString('utf8'), rows);
    const latest = new Map<string, Fact>();
    for (const f of rows) {
      const t = Date.parse(f.ts);
      if (t >= beforeMs || t >= endMs) continue;
      const key = JSON.stringify([f.type, f.seat]);
      const prev = latest.get(key);
      if (!prev || Date.parse(prev.ts) <= t) latest.set(key, f);
    }
    return [...latest.values()];
  } finally { closeSync(fd); }
}

/** One forward pass over the monolith, then the hot path never repeats it. Fail-open. */
export function ensureHandIndex(ledgerPath: string): void {
  const ready = handIndexReady(ledgerPath);
  if (existsSync(ready) || !existsSync(ledgerPath)) return;
  try {
    const fd = openSync(ledgerPath, 'r');
    try {
      const size = fstatSync(fd).size;
      let pos = 0;
      let carry = '';
      const out: string[] = [];
      const collect = (line: string) => {
        if (!/"type"\s*:\s*"(hand|work)"/.test(line)) return;
        try {
          const row = JSON.parse(line) as Fact;
          if (row.seat && isHandState(row)) out.push(line);
        } catch { /* skip malformed legacy rows */ }
      };
      while (pos < size) {
        const len = Math.min(1024 * 1024, size - pos);
        const buf = Buffer.alloc(len);
        readSync(fd, buf, 0, len, pos);
        pos += len;
        const parts = (carry + buf.toString('utf8')).split('\n');
        carry = parts.pop() ?? '';
        for (const line of parts) collect(line);
      }
      collect(carry);
      if (out.length) appendFileSync(handSidecarPath(ledgerPath), out.join('\n') + '\n');
      writeFileSync(ready, String(size));
    } finally { closeSync(fd); }
  } catch { /* fail-open: the 24h tail still answers */ }
}
