// GATE-DESK-ROOM-PHASE-SLOW (12-18 19:45 · P0) — the gate desk's room phase reads the resource ledger from a byte offset, not whole.
// S: every desk tick is a fresh process; its room phase (liveLaneHosts ⊕ resourceFacts ⊕ liveKnobLookup) parsed the whole 219 MB /
//    660k-row ledger (readResourceLedgerShared · 1.2–4 s at load 45–50) and re-folded the world per lane — 12-18 10:42Z the tick took
//    36.9 s of its 30 s budget (room 34.8 s). The in-process tail cache (#43194) does not survive the process.
// C: the room needs two things only — the world fold (world-actor ⊕ world-sweep ⊕ world-control) and the slot rows (lease.* ⊕
//    slot-capacity-policy) — not the 660k events.
// A: a memo file beside the ledger (views/room-view.v2.json) keeps the world fold ⊕ the slot rows at a byte offset ⊕ the ledger's
//    identity (dev · ino) ⊕ a head/tail signature of the folded range. A read continues from the offset (appended whole lines only);
//    a replaced (compaction rename → new inode), shrunk or rewritten ledger is folded from the head again. The ledger itself is
//    never written here — its writers and the compactor are untouched.
// 세 얼굴: 관측 = lastRoomViewRead() (source memory|memo|full · tail bytes) ⊕ debug `resource-ledger.room-view` on a full fold ·
//          판단 근거 = the identity/signature check (any doubt → full fold) · 수복과 인계 = deleting the memo is always safe (the next
//          read folds from the head) · golden scene room-view.sim.test.ts (full ≡ incremental across append · compaction · rewrite).
import { closeSync, existsSync, fstatSync, mkdirSync, openSync, readFileSync, readSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { debug } from '../debug/log.js';
import { refuseProductionLedgerWriteInTest } from '../harness/ledger-write-guard.js';
import { parseResourceLedgerEvents, resourceLedgerPath, type ResourceLedgerEvent } from './resource-ledger.js';
import { readHeldRows } from './held-overlay.js';
import { emptyWorldFold, finishWorld, foldWorldInto, worldFoldFromJson, worldFoldToJson, type WorldFold, type WorldView } from './world-registry.js';

export interface RoomLedgerView {
  /** The world fold up to `size` — judge it with finishWorld(fold, now); never mutate it. */
  readonly worldFold: WorldFold;
  /** Ordered lease transitions and the last RES policy per kind and host (what slotLeaseRecords · latestSlotCapacityPolicy fold). */
  readonly slotEvents: readonly ResourceLedgerEvent[];
}
export interface RoomViewRead { readonly path: string; readonly source: 'memory' | 'memo' | 'full'; readonly fromBytes: number; readonly tailBytes: number; readonly why: string | null }

const SIG_BYTES = 256; // not-policy: same head/tail window as the shared reader's tail cache (#43194)
const MEMO_REWRITE_TAIL_BYTES = 1 << 20; // not-policy: cache upkeep — re-save the memo once ≥ 1 MiB was folded past it
const MEMO_VERSION = 2;

export const isSlotRow = (e: { event: string }): boolean => e.event.startsWith('lease.') || e.event === 'slot-capacity-policy';
export const roomViewMemoPath = (ledgerPath: string): string => join(dirname(ledgerPath), 'views', `room-view.v${MEMO_VERSION}.json`);

interface Held { dev: number; ino: number; size: number; ctimeMs: number; sig: string; fold: WorldFold; slotEvents: readonly ResourceLedgerEvent[]; savedSize: number }
const memory = new Map<string, Held>();
let lastRead: RoomViewRead | null = null;
export const lastRoomViewRead = (): RoomViewRead | null => lastRead;
export function resetRoomViewMemory(): void { memory.clear(); lastRead = null; }

function readSlice(fd: number, start: number, len: number): Buffer {
  const buf = Buffer.alloc(Math.max(0, len));
  let off = 0;
  while (off < buf.length) { const n = readSync(fd, buf, off, buf.length - off, start + off); if (n <= 0) break; off += n; }
  return off === buf.length ? buf : buf.subarray(0, off);
}
const sigOf = (fd: number, end: number): string => end <= 0 ? ''
  : `${readSlice(fd, 0, Math.min(SIG_BYTES, end)).toString('base64')}:${readSlice(fd, Math.max(0, end - SIG_BYTES), Math.min(SIG_BYTES, end)).toString('base64')}`;

function loadMemo(path: string): Held | null {
  try {
    const j = JSON.parse(readFileSync(roomViewMemoPath(path), 'utf8')) as Record<string, unknown>;
    if (j.v !== MEMO_VERSION || typeof j.dev !== 'number' || typeof j.ino !== 'number' || typeof j.ctimeMs !== 'number' || !Number.isSafeInteger(j.size) || typeof j.size !== 'number' || j.size < 0 || typeof j.sig !== 'string' || !Array.isArray(j.slotEvents)) return null;
    return { dev: j.dev, ino: j.ino, size: j.size, ctimeMs: j.ctimeMs, sig: j.sig, fold: worldFoldFromJson(j.world), slotEvents: Object.freeze(j.slotEvents as ResourceLedgerEvent[]), savedSize: j.size };
  } catch { return null; }
}

function saveMemo(path: string, h: Held): void {
  const memo = roomViewMemoPath(path);
  const dir = dirname(memo);
  try {
    if (refuseProductionLedgerWriteInTest(dir, 'resource-ledger-room-view')) return;
    mkdirSync(dir, { recursive: true });
    const tmp = `${memo}.${process.pid}.tmp`;
    try {
      writeFileSync(tmp, JSON.stringify({ v: MEMO_VERSION, dev: h.dev, ino: h.ino, size: h.size, ctimeMs: h.ctimeMs, sig: h.sig, at: new Date().toISOString(), world: worldFoldToJson(h.fold), slotEvents: h.slotEvents }));
      renameSync(tmp, memo);
      h.savedSize = h.size;
    } catch { rmSync(tmp, { force: true }); }
  } catch { /* the memo is a cache — the next read folds from the head */ }
}

// A frozen snapshot lets both slot indexes survive repeated lane reads. Lease transitions
// depend on order, but a capacity lookup only sees the final RES row for its key.
function advanceSlots(previous: readonly ResourceLedgerEvent[], tail: readonly ResourceLedgerEvent[]) {
  const leases: ResourceLedgerEvent[] = [];
  const policies = new Map<string, ResourceLedgerEvent>();
  for (const rows of [previous, tail]) for (const row of rows) {
    if (row.event === 'slot-capacity-policy') {
      if (row.writer === 'RES') policies.set(JSON.stringify([row.policy.kind, row.policy.host]), row);
    } else if (isSlotRow(row)) leases.push(row);
  }
  for (const policy of policies.values()) leases.push(policy);
  return Object.freeze(leases);
}

// Detect same-length edits even outside the two signature windows. Growth follows
// the ledger's append contract, and compaction replaces the inode.
const holds = (h: Held | null | undefined, dev: number, ino: number, size: number, ctimeMs: number, fd: number): h is Held =>
  !!h && h.dev === dev && h.ino === ino && (size > h.size || (size === h.size && ctimeMs === h.ctimeMs)) && sigOf(fd, h.size) === h.sig;

/** The room's view of the resource ledger: from memory, else the memo file, else from the head — each only advanced by the whole
 *  lines appended since. Parse errors throw exactly as the whole-ledger readers do. */
export function readRoomLedgerView(path = resourceLedgerPath()): RoomLedgerView {
  if (!existsSync(path)) { memory.delete(path); lastRead = { path, source: 'full', fromBytes: 0, tailBytes: 0, why: 'no ledger' }; return { worldFold: emptyWorldFold(), slotEvents: [] }; }
  const fd = openSync(path, 'r');
  try {
    const st = fstatSync(fd);
    const pick = (): { h: Held; source: RoomViewRead['source']; why: string | null } => {
      const mem = memory.get(path);
      if (holds(mem, st.dev, st.ino, st.size, st.ctimeMs, fd)) return { h: mem, source: 'memory', why: null };
      const memo: Held | null = loadMemo(path);
      if (holds(memo, st.dev, st.ino, st.size, st.ctimeMs, fd)) return { h: memo, source: 'memo', why: null };
      // the guard narrowed `memo` to null above — read the miss reason off a widened alias
      const m = memo as Held | null;
      const why = !m ? 'no memo' : m.dev !== st.dev || m.ino !== st.ino ? 'ledger replaced (new inode)' : st.size < m.size ? 'ledger shrank' : 'ledger rewritten (signature)';
      return { h: { dev: st.dev, ino: st.ino, size: 0, ctimeMs: st.ctimeMs, sig: '', fold: emptyWorldFold(), slotEvents: Object.freeze([]), savedSize: -1 }, source: 'full', why };
    };
    const { h, source, why } = pick();
    const from = h.size;
    const chunk = readSlice(fd, from, st.size - from);
    // only whole lines (a writer mid-append leaves a partial last line · a complete last line without newline still counts — as the shared reader)
    const lastNl = chunk.lastIndexOf(0x0a);
    const rest = chunk.subarray(lastNl + 1).toString('utf8').trim();
    let restComplete = false;
    if (rest) { try { JSON.parse(rest); restComplete = true; } catch { restComplete = false; } }
    const whole = restComplete || !rest ? chunk.length : lastNl + 1;
    if (whole > 0) {
      // the view folds world and slot rows only, so an observation row of a newer build cannot change its answer
      const events = parseResourceLedgerEvents(chunk.subarray(0, whole).toString('utf8'), { skipNewerObservations: true });
      foldWorldInto(h.fold, events);
      if (events.some(isSlotRow)) h.slotEvents = advanceSlots(h.slotEvents, events);
      h.size = from + whole;
      h.sig = sigOf(fd, h.size);
    }
    h.ctimeMs = st.ctimeMs; h.dev = st.dev; h.ino = st.ino;
    memory.set(path, h);
    if (source === 'full' || h.size - h.savedSize >= MEMO_REWRITE_TAIL_BYTES) saveMemo(path, h);
    lastRead = { path, source, fromBytes: from, tailBytes: whole, why };
    if (source === 'full') { try { debug.log('resource-ledger', 'room-view-full-fold', { why, bytes: whole }); } catch { /* observe only */ } }
    const held = readHeldRows(path);
    if (held.length === 0) return { worldFold: h.fold, slotEvents: h.slotEvents };
    const worldFold = { ...h.fold, m: new Map(h.fold.m) };
    foldWorldInto(worldFold, held);
    return { worldFold, slotEvents: h.slotEvents };
  } finally { closeSync(fd); }
}

/** WORLD-READERS-USE-VIEW — the world judged at `now`, for a program that needs no other ledger row. It gives the answer of
 *  `foldWorld(readResourceLedger(path), now)` without parsing and holding the whole ledger. */
export function readWorldView(path: string | undefined, now: Date): WorldView {
  return finishWorld(readRoomLedgerView(path).worldFold, now);
}
