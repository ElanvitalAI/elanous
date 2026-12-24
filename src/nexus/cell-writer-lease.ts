// CELL-WRITER-LEASE-LEDGER (0.4.3 P0) — one nexus ledger of who writes a checklist cell.
// S: 258/630 ✋ on 11-28 were «writer · owner · handover unknown» because the only writer fact was a checklist
//    history event (seat + time). work next and the ✋ resolver then guessed from PRs and prose.
// C: a claim needs seat · worktree · head · started · ended · last receipt in one place both doors read first.
// A: this file. graphs/policies/work-pull.yaml writer.lease_min is the silence window — not a second number in TS.
// 세 얼굴: 관측 = the jsonl row · 판단 = acquire/release/sweep (rules only) · 수복 = a refused second seat keeps the first row.
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

/** Minutes of silence with no receipt before the cell returns. Source: graphs/policies/work-pull.yaml writer.lease_min. */
export function writerLeaseSilenceMin(root = join(import.meta.dir, '../..')): number {
  const path = join(root, 'graphs', 'policies', 'work-pull.yaml');
  const text = readFileSync(path, 'utf8');
  const writer = text.split(/^writer:\s*$/m)[1] ?? '';
  const match = /^[ \t]+lease_min:\s*(\d+(?:\.\d+)?)\s*$/m.exec(writer.split(/^[A-Za-z_][\w-]*:/m)[0] ?? '');
  const lease = match ? Number(match[1]) : NaN;
  if (!Number.isFinite(lease) || lease <= 0) throw new Error(`work-pull policy: writer.lease_min must be a number > 0 (${path})`);
  return lease;
}

export interface CellWriterLease {
  readonly cell: string;
  readonly version: string;
  readonly seat: string;
  readonly worktree: string;
  readonly head: string;
  readonly startedAt: string;
  readonly endedAt: string | null;
  readonly lastReceiptAt: string | null;
  readonly lastReceipt: string | null;
  /** WORKER-UNIFY-ONE-DOOR — who took it through the assignment door (src/worker/assign.ts): worker id · observed brain ·
   *  host · door. Absent on rows written before the door (and on renewals that do not name one — the held row's stays). */
  readonly assignment?: LeaseAssignment;
}

export interface LeaseAssignment {
  readonly worker: string;
  readonly brain: string | null;
  readonly host: string | null;
  /** hand-pull (`eln work next`) · dsp-hand-turn · fleet-spawn · mission · door (a direct assignWork call). */
  readonly door: string;
}

export type AcquireResult =
  | { readonly ok: true; readonly lease: CellWriterLease; readonly renewed: boolean }
  | { readonly ok: false; readonly reason: 'held'; readonly holder: CellWriterLease };

export interface LeaseStore {
  readonly read: () => readonly CellWriterLease[];
  /** Fail closed on malformed rows when a caller must prove the ledger is complete. */
  readonly readStrict?: () => readonly CellWriterLease[];
  readonly append: (row: CellWriterLease) => void;
}

const seatOf = (seat: string): string => seat.trim().toUpperCase();
const keyOf = (version: string, cell: string): string => `${version.trim()}\u0000${cell.trim().toUpperCase()}`;

/** Shared ownership key matching WorkerRow.owner (`src/nexus/worker-registry/types.ts`). */
export const workerOwnershipKey = (seatOrOwner: string | null | undefined): string =>
  (seatOrOwner ?? '').trim().toUpperCase();

/** Absorbed predecessor cells unified into the single nexus writer lease & reader chain. */
export const CELL_WRITER_LEASE_ABSORBED: ReadonlyArray<{
  readonly id: string;
  readonly absorbedInto: string;
  readonly enforcement: string;
}> = [
  { id: 'WRITER-CHECK-INTENT-GATE-E4', absorbedInto: 'src/steward/space/writer-resolver.ts#resolveWriterCheck', enforcement: 'reads cell-writer-leases.jsonl before PR/commit fallback' },
  { id: 'WORK-PULL-OPEN-PR-WRITER', absorbedInto: 'src/steward/space/work-next.ts#workNext', enforcement: 'records and checks single-writer nexus lease on claim' },
  { id: 'CELL-OWNER-RELEASE-VERB', absorbedInto: 'src/nexus/cell-writer-lease.ts#releaseLease', enforcement: 'explicit owner/seat lease closure on work release and silence sweep' },
];

export interface WriterAuditKpi {
  readonly totalHands: number;
  readonly leaseAnswered: number;
  readonly unknownWriterHands: number;
}

/** Audit ledger KPI: count writer-unknown ✋ events remaining after nexus lease lookup (target: 0/day). */
export function summarizeWriterCheckKpi(outcomes: ReadonlyArray<{ readonly resolvedByLease: boolean; readonly cause?: string }>): WriterAuditKpi {
  let leaseAnswered = 0;
  let unknownWriterHands = 0;
  for (const row of outcomes) {
    if (row.resolvedByLease) leaseAnswered += 1;
    else if (row.cause === 'writer-unknown' || row.cause === 'writer-handover') unknownWriterHands += 1;
  }
  return { totalHands: outcomes.length, leaseAnswered, unknownWriterHands };
}

export function isLease(value: unknown): value is CellWriterLease {
  if (!value || typeof value !== 'object') return false;
  const row = value as Record<string, unknown>;
  return typeof row.cell === 'string' && typeof row.version === 'string' && typeof row.seat === 'string'
    && typeof row.worktree === 'string' && typeof row.head === 'string' && typeof row.startedAt === 'string'
    && (row.endedAt === null || typeof row.endedAt === 'string')
    && (row.lastReceiptAt === null || typeof row.lastReceiptAt === 'string')
    && (row.lastReceipt === null || typeof row.lastReceipt === 'string');
}

/** Latest row per cell. A later append wins; a bad line is skipped. */
export function foldLeases(rows: readonly CellWriterLease[]): Map<string, CellWriterLease> {
  const out = new Map<string, CellWriterLease>();
  for (const row of rows) out.set(keyOf(row.version, row.cell), row);
  return out;
}

/** The fold of one append-only row list, kept while the list has the same length (a pull asks once per candidate cell). */
const foldOf = new WeakMap<object, { readonly length: number; readonly fold: Map<string, CellWriterLease> }>();
function sharedFold(rows: readonly CellWriterLease[]): Map<string, CellWriterLease> {
  const hit = foldOf.get(rows);
  if (hit && hit.length === rows.length) return hit.fold;
  const fold = foldLeases(rows);
  foldOf.set(rows, { length: rows.length, fold });
  return fold;
}

export function fileLeaseStore(path: string): LeaseStore {
  return {
    read: () => {
      if (!existsSync(path)) return [];
      const rows: CellWriterLease[] = [];
      for (const line of readFileSync(path, 'utf8').split('\n')) {
        const text = line.trim();
        if (!text) continue;
        try {
          const parsed: unknown = JSON.parse(text);
          if (isLease(parsed)) rows.push(parsed);
        } catch { /* a torn line never hides the rows before it */ }
      }
      return rows;
    },
    readStrict: () => {
      if (!existsSync(path)) return [];
      return readFileSync(path, 'utf8').split('\n').filter(line => line.trim()).map(line => {
        const row: unknown = JSON.parse(line);
        if (!isLease(row)) throw new Error(`Invalid lease row in ${path}`);
        return row;
      });
    },
    append: (row) => {
      mkdirSync(dirname(path), { recursive: true });
      appendFileSync(path, `${JSON.stringify(row)}\n`);
    },
  };
}

/** The writer-lease ledger path inside an instance universe (prod `~/.elanous`, a `--test` root, or any explicit root). */
export function cellWriterLeasePath(instanceRoot: string): string {
  return join(instanceRoot, 'nexus', 'cell-writer-leases.jsonl');
}

/**
 * SEAT-POOL-IDLE-IGNORES-WIP — the seats holding an ACTIVE work (WIP) lease right now: the latest row per cell
 * (`foldLeases`), kept while `activeLease` still counts it. A hand in this set is never idle — the hand pool and the
 * steward matching table read this before any idle classification, so a lease holder is neither an assignment
 * candidate nor an idle-hand KPI until its lease ends.
 */
export function activeWipSeats(rows: readonly CellWriterLease[], nowMs: number, silenceMin?: number): ReadonlySet<string> {
  const busy = new Set<string>();
  for (const row of foldLeases(rows).values()) {
    if (activeLease([row], row.version, row.cell, nowMs, silenceMin)) busy.add(seatOf(row.seat));
  }
  return busy;
}

export function activeLease(rows: readonly CellWriterLease[], version: string, cell: string, nowMs: number, silenceMin?: number): CellWriterLease | undefined {
  const windowMin = silenceMin ?? writerLeaseSilenceMin();
  return activeRow(sharedFold(rows).get(keyOf(version, cell)), nowMs, windowMin);
}

/** Fold once for callers that resolve many cells at the same instant. */
export function indexActiveLeases(rows: readonly CellWriterLease[], nowMs: number, silenceMin = writerLeaseSilenceMin()): (version: string, cell: string) => CellWriterLease | undefined {
  const index = foldLeases(rows);
  for (const [key, row] of index) {
    if (!activeRow(row, nowMs, silenceMin)) index.delete(key);
  }
  return (version, cell) => index.get(keyOf(version, cell));
}

function activeRow(row: CellWriterLease | undefined, nowMs: number, windowMin: number): CellWriterLease | undefined {
  if (!row || row.endedAt) return undefined;
  const basis = Date.parse(row.lastReceiptAt ?? row.startedAt);
  if (!Number.isFinite(basis) || !Number.isFinite(nowMs)) return row;
  if (nowMs - basis > windowMin * 60_000) return undefined; // Source: #41991 — 60 s/min, SI minute, not a policy knob
  return row;
}

/** One writer per cell. The same seat renews (receipt); a second seat is refused while the first is inside the silence window. */
export function acquireLease(store: LeaseStore, input: { version: string; cell: string; seat: string; worktree: string; head: string; nowMs: number; receipt?: string; assignment?: LeaseAssignment }, silenceMin?: number): AcquireResult {
  const windowMin = silenceMin ?? writerLeaseSilenceMin();
  const held = activeLease(store.read(), input.version, input.cell, input.nowMs, windowMin);
  const seat = seatOf(input.seat);
  if (held && seatOf(held.seat) !== seat) return { ok: false, reason: 'held', holder: held };
  const now = new Date(input.nowMs).toISOString();
  const lease: CellWriterLease = {
    cell: input.cell.trim(),
    version: input.version.trim(),
    seat,
    worktree: input.worktree,
    head: input.head,
    startedAt: held?.startedAt ?? now,
    endedAt: null,
    lastReceiptAt: input.receipt ? now : held?.lastReceiptAt ?? null,
    lastReceipt: input.receipt ?? held?.lastReceipt ?? null,
    ...((input.assignment ?? held?.assignment) ? { assignment: input.assignment ?? held!.assignment! } : {}),
  };
  store.append(lease);
  return { ok: true, lease, renewed: !!held };
}

/** Record a receipt timestamp & ref on an active lease held by `seat`. Returns the updated lease or undefined if not held. */
export function recordLeaseReceipt(store: LeaseStore, input: { version: string; cell: string; seat: string; receipt: string; nowMs: number }): CellWriterLease | undefined {
  const held = activeLease(store.read(), input.version, input.cell, input.nowMs);
  if (!held || workerOwnershipKey(held.seat) !== workerOwnershipKey(input.seat)) return undefined;
  const now = new Date(input.nowMs).toISOString();
  const updated: CellWriterLease = { ...held, lastReceiptAt: now, lastReceipt: input.receipt };
  store.append(updated);
  return updated;
}

/** Close the row. A seat that does not hold it is a no-op (the holder stays). */
export function releaseLease(store: LeaseStore, input: { version: string; cell: string; seat: string; nowMs: number }): CellWriterLease | undefined {
  const held = activeLease(store.read(), input.version, input.cell, input.nowMs, Number.POSITIVE_INFINITY);
  if (!held || seatOf(held.seat) !== seatOf(input.seat)) return undefined;
  const closed: CellWriterLease = { ...held, endedAt: new Date(input.nowMs).toISOString() };
  store.append(closed);
  return closed;
}

/** Close only the requested cell before its replacement hides the expired row in the fold. */
export function reclaimSilentWriter(store: LeaseStore, version: string, cell: string, nowMs: number, silenceMin: number): CellWriterLease | undefined {
  const row = activeLease(store.read(), version, cell, nowMs, Number.POSITIVE_INFINITY);
  if (!row || activeRow(row, nowMs, silenceMin)) return undefined;
  const closed = { ...row, endedAt: new Date(nowMs).toISOString() };
  store.append(closed);
  return closed;
}

/** Cells past the silence window with no receipt. Readers treat them as returned; this writes the end so the next read is closed. */
export function sweepSilent(store: LeaseStore, nowMs: number, silenceMin?: number): readonly CellWriterLease[] {
  const windowMin = silenceMin ?? writerLeaseSilenceMin();
  const returned: CellWriterLease[] = [];
  for (const row of foldLeases(store.read()).values()) {
    if (row.endedAt) continue;
    if (activeLease([row], row.version, row.cell, nowMs, windowMin)) continue;
    const closed: CellWriterLease = { ...row, endedAt: new Date(nowMs).toISOString() };
    store.append(closed);
    returned.push(closed);
  }
  return returned;
}

/** The line a ✋ gets when the ledger already names the writer. Undefined = the ledger has nothing to say. */
export function leaseAnswer(row: CellWriterLease | undefined, asker: string): string | undefined {
  if (!row) return undefined;
  const mine = seatOf(row.seat) === seatOf(asker);
  const who = mine ? 'you hold' : `${row.seat} holds`;
  const receipt = row.lastReceipt ? ` · last receipt ${row.lastReceipt} at ${row.lastReceiptAt}` : ' · no receipt yet';
  return `${who} ${row.cell} (${row.version}) · worktree ${row.worktree} · head ${row.head} · since ${row.startedAt}${receipt}`
    + (mine ? ' — proceed' : ` — continue on top of ${row.seat}'s worktree, do not open a second writer`);
}
