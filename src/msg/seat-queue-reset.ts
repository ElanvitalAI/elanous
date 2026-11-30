// SEAT-QUEUE-RESET (대표 11-30 06:0x «외부에서 막힌 대기열·메시지 리셋 장치를 만들어라») — one outside door that cleans a seat's
// blocked mail queue without touching its tab: `eln seat queue reset <seat> [--keep crown,p0,p1,hand-raise,decision] [--dry-run]`.
//
// S: 11-30 06:4x OP showed «📩 31 held · Queue 98». The only way to clean it was `msg clear` on the ledger, and the TUI's
//    memory queue kept every mail that was acked by id. An in-place restart carried all of them too (carry «notices 51»).
// A: the ledger is the record, so the reset works on the ledger and the TUI follows at its next boundary:
//    ① every unread mail outside the keep classes folds into ONE card (the msg clear `fold-into-card` door: per-id ack ·
//       receipt in the msg clear receipt format · `eln msg clear --undo <receipt>` reverts it)
//    ② the keep classes stay unread (structured fields only — crown · p0 · p1 · hand-raise · decision)
//    ③ a signal file `<instance>/seat-control/queue-reset-<SEAT>.json` tells the TUI to drop the folded ids at its next
//       turn boundary (seat-mail-arrival.ts ⑤ drops acked ids · the TUI writes the `.done.json` outcome there)
//       · an in-place restart never carries ledger mail (seat-inplace-wire.ts ⑥)
//    ④ the result = before / after counts and the kept ids
// 세 얼굴: 관측 = the receipt ⊕ the signal ⊕ its `.done.json` (TUI before/after) ⊕ `seat.queue-reset` logs · 판단 근거 = keep classes
//          (structured) · 수복과 인계 = `eln msg clear --undo <receipt>` · the steward's automatic run records an incident.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { canonicalMessageAddress, type Message, type MsgStore } from './msg-store.js';
import { isHandRaiseMail } from './hand-raise-ladder.js';
import { applyClear, planClear, type ClearReceipt } from './msg-clear.js';

export const QUEUE_KEEP_CLASSES = ['crown', 'p0', 'p1', 'hand-raise', 'decision'] as const;
export type QueueKeepClass = typeof QUEUE_KEEP_CLASSES[number];

const P0_KINDS = new Set(['alert', 'incident', 'urgent', 'interrupt', 'release-stop']);
const DECISION_KINDS = new Set(['question', 'ask', 'decision', 'consult']);
const low = (v: unknown): string => (typeof v === 'string' ? v.trim().toLowerCase() : '');

/** The keep class of one mail from its structured fields (never the body). null = foldable (info · digest · status · repeats). */
export function queueKeepClassOf(m: Pick<Message, 'crownDirective' | 'origin' | 'priority' | 'kind' | 'intent' | 'refs'>): QueueKeepClass | null {
  if (m.crownDirective || m.origin?.kind === 'human' || m.origin?.delegatedByCrown === true) return 'crown';
  if (isHandRaiseMail(m)) return 'hand-raise';
  if ((typeof m.priority === 'number' && m.priority >= 1) || P0_KINDS.has(low(m.kind)) || low(m.intent) === 'alert') return 'p0';
  if (low(m.intent) === 'decision' || DECISION_KINDS.has(low(m.kind))) return 'decision';
  if (low(m.intent) === 'request' || low(m.kind) === 'request') return 'p1';
  return null;
}

export function parseKeepClasses(raw: string | undefined): Set<QueueKeepClass> {
  if (raw === undefined || raw.trim() === '') return new Set(QUEUE_KEEP_CLASSES);
  const out = new Set<QueueKeepClass>();
  for (const part of raw.split(',').map((p) => p.trim().toLowerCase()).filter(Boolean)) {
    if (!(QUEUE_KEEP_CLASSES as readonly string[]).includes(part)) throw new Error(`--keep: unknown class «${part}» (${QUEUE_KEEP_CLASSES.join(',')})`);
    out.add(part as QueueKeepClass);
  }
  return out;
}

export const queueResetSignalPath = (instanceRoot: string, seat: string): string =>
  join(instanceRoot, 'seat-control', `queue-reset-${canonicalMessageAddress(seat)}.json`);
export const queueResetDonePath = (instanceRoot: string, seat: string): string =>
  join(instanceRoot, 'seat-control', `queue-reset-${canonicalMessageAddress(seat)}.done.json`);

export interface QueueResetSignal {
  readonly version: 1; readonly seat: string; readonly at: string; readonly by: string;
  readonly keptIds: readonly number[]; readonly foldedIds: readonly number[]; readonly receipt: string | null; readonly cardId: number | null;
}
export interface QueueResetDone {
  readonly version: 1; readonly seat: string; readonly signalAt: string; readonly appliedAt: string;
  /** The TUI's own logical queue (every item) before and after the boundary drop · seat mail only. */
  readonly before: number; readonly after: number; readonly seatMailBefore: number; readonly seatMailAfter: number; readonly dropped: number;
}

export interface QueueResetResult {
  readonly seat: string; readonly dryRun: boolean;
  readonly before: number; readonly after: number;
  readonly kept: readonly { readonly id: number; readonly cls: QueueKeepClass; readonly from: string }[];
  readonly folded: number;
  readonly receiptPath: string | null; readonly receipt: ClearReceipt | null; readonly signalPath: string | null;
}

/** Plan (and with `apply`, run) one reset. Pure over the store and the instance root. */
export function runSeatQueueReset(store: MsgStore, input: {
  readonly seat: string; readonly keep: ReadonlySet<QueueKeepClass>; readonly by: string; readonly now: Date;
  readonly apply: boolean; readonly instanceRoot: string;
}): QueueResetResult {
  const seat = canonicalMessageAddress(input.seat);
  const all = planClear(store, { to: seat, includeProtected: true }, input.now).selected;
  const kept: { id: number; cls: QueueKeepClass; from: string }[] = [];
  const fold: Message[] = [];
  for (const m of all) {
    const cls = queueKeepClassOf(m);
    if (cls !== null && input.keep.has(cls)) kept.push({ id: m.id, cls, from: m.from }); else fold.push(m);
  }
  const base = { seat, dryRun: !input.apply, before: all.length, kept, folded: fold.length };
  if (!input.apply || fold.length === 0) {
    return { ...base, after: input.apply ? all.length : kept.length + (fold.length ? 2 : 0), receiptPath: null, receipt: null, signalPath: null };
  }
  const ids = fold.map((m) => m.id);
  const filters = { to: seat, ids, includeProtected: true };
  const plan = planClear(store, filters, input.now);
  const { receiptPath, receipt } = applyClear(store, plan, { filters, by: canonicalMessageAddress(input.by), now: input.now, foldIntoCard: true });
  const signalPath = queueResetSignalPath(input.instanceRoot, seat);
  const signal: QueueResetSignal = { version: 1, seat, at: input.now.toISOString(), by: canonicalMessageAddress(input.by),
    keptIds: kept.map((k) => k.id), foldedIds: ids, receipt: receiptPath, cardId: receipt.cardId ?? null };
  mkdirSync(join(input.instanceRoot, 'seat-control'), { recursive: true });
  const tmp = `${signalPath}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(signal, null, 2)}\n`);
  renameSync(tmp, signalPath);
  // after = what stays unread: the kept mail ⊕ the card ⊕ the clear notice.
  const after = planClear(store, { to: seat, includeProtected: true }, input.now).selected.length;
  return { ...base, after, receiptPath, receipt, signalPath };
}

/** TUI side — the signal the next boundary applies (null = none · unreadable = null, the ledger drop still runs). */
export function readQueueResetSignal(instanceRoot: string, seat: string): QueueResetSignal | null {
  const path = queueResetSignalPath(instanceRoot, seat);
  if (!existsSync(path)) return null;
  try {
    const raw = JSON.parse(readFileSync(path, 'utf8')) as QueueResetSignal;
    return raw && raw.version === 1 && Array.isArray(raw.foldedIds) ? raw : null;
  } catch { return null; }
}

/** TUI side — record the boundary outcome and retire the signal (the `.done.json` is the OUTCOME evidence). */
export function writeQueueResetDone(instanceRoot: string, signal: QueueResetSignal, done: Omit<QueueResetDone, 'version' | 'seat' | 'signalAt'>): string {
  const path = queueResetDonePath(instanceRoot, signal.seat);
  const row: QueueResetDone = { version: 1, seat: signal.seat, signalAt: signal.at, ...done };
  writeFileSync(path, `${JSON.stringify(row, null, 2)}\n`);
  try { renameSync(queueResetSignalPath(instanceRoot, signal.seat), `${queueResetSignalPath(instanceRoot, signal.seat)}.applied`); } catch { /* already retired */ }
  return path;
}

export function readQueueResetDone(instanceRoot: string, seat: string): QueueResetDone | null {
  const path = queueResetDonePath(instanceRoot, seat);
  if (!existsSync(path)) return null;
  try { return JSON.parse(readFileSync(path, 'utf8')) as QueueResetDone; } catch { return null; }
}
