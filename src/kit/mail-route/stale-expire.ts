// MAIL-STALE-EXPIRE (0.4.6 P1):
// Coordinator inbox 12h+ stale hand-raise & steward-exception auto-triage:
//   - If the referenced cell already moved -> 1-line current-status reply (`replyTo`) + per-id ack (`done`).
//   - If the cell is still stalled -> 1 steward card to `steward_seat` + per-id ack (`done`).
//   - Crown original text (`\u{1F451}`) & `crown-directive` / delegated / human mail -> strictly excluded.
//   - Never deletes any row from `MsgStore` (append-only ledger; deleted = 0).
// Policy numbers live solely in `graphs/policies/mail-stale-expire.yaml` (zero hardcoded thresholds here).
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { debug } from '../../debug/log.js';
import type { AgentBody, Observation, PlannedAction, Subject } from '../../loop-agent/runtime.js';
import { canonicalSeatId, type Message, type MsgStore } from '../../msg/msg-store.js';
import { isProxyLaneMail } from '../../msg/proxy-lane.js';

const repoRoot = resolve(import.meta.dir, '../../..');
const defaultPolicyPath = join(repoRoot, 'graphs', 'policies', 'mail-stale-expire.yaml');
const crownGlyph = '\u{1F451}';
const raisedHandGlyph = '\u270B';

export interface MailStaleExpirePolicy {
  readonly version: number;
  readonly staleHours: number;
  readonly stewardSeat: string;
  readonly maxPerSweep: number;
  readonly coordinators: ReadonlySet<string>;
  readonly targetKinds: ReadonlySet<string>;
  readonly targetRefPrefixes: readonly string[];
  readonly crownSenders: ReadonlySet<string>;
  readonly crownRefPrefixes: readonly string[];
}

export interface CellProgressState {
  readonly cellId: string;
  readonly moved: boolean;
  readonly statusLine: string;
}

export interface StaleExpireItemReceipt {
  readonly msgId: number;
  readonly from: string;
  readonly to: string;
  readonly cellId: string | null;
  readonly outcome:
    | 'replied-and-acked'
    | 'steward-carded'
    | 'excluded-crown'
    | 'skipped-fresh'
    | 'skipped-kind'
    | 'skipped-concurrent'
    | 'read-failed'
    | 'write-failed';
  readonly postedId?: number;
  readonly reusedExistingPost?: boolean;
  readonly error?: string;
}

export interface StaleExpireSweepReceipt {
  readonly seat: string;
  readonly scanned: number;
  readonly repliedAndAcked: number;
  readonly stewardCards: number;
  readonly deleted: number;
  readonly excludedCrown: number;
  readonly skippedFresh: number;
  readonly skippedOtherKind: number;
  readonly skippedConcurrent: number;
  readonly writeFailures: number;
  readonly readFailed: boolean;
  readonly readError?: string;
  readonly remainingStaleUnacked: number;
  readonly items: readonly StaleExpireItemReceipt[];
}

function asStringList(raw: unknown, field: string): string[] {
  if (!Array.isArray(raw) || raw.length === 0 || !raw.every((x) => typeof x === 'string' && x.trim().length > 0)) {
    throw new Error(`mail-stale-expire policy: ${field} must be a non-empty string list`);
  }
  return raw.map((x) => x.trim());
}

/** Pure: parse and validate `graphs/policies/mail-stale-expire.yaml` (fail-closed on any missing/invalid field). */
export function parseMailStaleExpirePolicy(doc: unknown): MailStaleExpirePolicy {
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) {
    throw new Error('mail-stale-expire policy must be a YAML mapping');
  }
  const d = doc as Record<string, unknown>;
  if (d.version !== 1) throw new Error('mail-stale-expire policy: version must be 1');
  if (typeof d.stale_hours !== 'number' || !Number.isFinite(d.stale_hours) || d.stale_hours <= 0) {
    throw new Error('mail-stale-expire policy: stale_hours must be a positive number');
  }
  if (typeof d.max_per_sweep !== 'number' || !Number.isInteger(d.max_per_sweep) || d.max_per_sweep < 1) {
    throw new Error('mail-stale-expire policy: max_per_sweep must be a positive integer');
  }
  if (typeof d.steward_seat !== 'string' || !d.steward_seat.trim()) {
    throw new Error('mail-stale-expire policy: steward_seat is required');
  }
  return {
    version: 1,
    staleHours: d.stale_hours,
    stewardSeat: canonicalSeatId(d.steward_seat),
    maxPerSweep: d.max_per_sweep,
    coordinators: new Set(asStringList(d.coordinators, 'coordinators').map(canonicalSeatId)),
    targetKinds: new Set(asStringList(d.target_kinds, 'target_kinds').map((s) => s.toLowerCase())),
    targetRefPrefixes: asStringList(d.target_ref_prefixes, 'target_ref_prefixes').map((s) => s.toLowerCase()),
    crownSenders: new Set(asStringList(d.crown_senders, 'crown_senders').map((s) => s.toUpperCase())),
    crownRefPrefixes: asStringList(d.crown_ref_prefixes, 'crown_ref_prefixes').map((s) => s.toLowerCase()),
  };
}

/** Read and validate the shipped (or custom) `mail-stale-expire.yaml` policy. */
export function loadMailStaleExpirePolicy(path = defaultPolicyPath): MailStaleExpirePolicy {
  const raw = readFileSync(path, 'utf8');
  return parseMailStaleExpirePolicy(parseYaml(raw));
}

/**
 * Pure: true when the message carries crown original text (`\u{1F451}`), a `crownDirective` field,
 * a `crown:` / `crown-directive` ref, a human/delegated crown origin, or a crown sender.
 * Such mail is NEVER auto-expired, replied, carded, or acked.
 */
export function isCrownProtectedMail(message: Message, policy: MailStaleExpirePolicy): boolean {
  if (typeof message.crownDirective === 'string' && message.crownDirective.trim().length > 0) return true;
  if (message.origin?.delegatedByCrown === true) return true;
  if (message.origin?.kind === 'human') return true;
  if (policy.crownSenders.has(message.from.trim().toUpperCase())) return true;
  if (isProxyLaneMail({ fromSeat: message.from, refs: message.refs ?? [] })) return true;
  if (message.refs?.some((ref) => policy.crownRefPrefixes.some((prefix) => ref.toLowerCase().startsWith(prefix)))) {
    return true;
  }
  if (message.body.includes(crownGlyph)) return true;
  if (message.body.toLowerCase().includes('crown-directive')) return true;
  return false;
}

/** Pure: true when the message is a hand-raise or steward-exception targeted by stale-expire triage. */
export function isStaleRaiseOrException(message: Message, policy: MailStaleExpirePolicy): boolean {
  const kind = (message.kind ?? '').trim().toLowerCase();
  if (kind && policy.targetKinds.has(kind)) return true;
  if (message.refs?.some((ref) => policy.targetRefPrefixes.some((prefix) => ref.toLowerCase().startsWith(prefix)))) {
    return true;
  }
  if (message.body.trimStart().startsWith(raisedHandGlyph)) return true;
  return false;
}

/** Pure: extract structured `cell:<ID>` references from a message's refs. */
export function extractCellIds(refs: readonly string[] | undefined): string[] {
  if (!refs || refs.length === 0) return [];
  const out: string[] = [];
  for (const ref of refs) {
    if (ref.startsWith('cell:')) {
      const id = ref.slice(5).trim();
      if (id) out.push(id);
    }
  }
  return out;
}

export interface SweepCoordinatorStaleOptions {
  readonly store: MsgStore;
  readonly seat: string;
  readonly now: Date;
  readonly policy?: MailStaleExpirePolicy;
  /** Resolve whether a referenced cell moved since `message.createdAt` (null / moved:false = stalled). */
  readonly lookupCell: (cellId: string, message: Message) => CellProgressState | null;
  /** Optional test hook invoked right before writing reply/card/ack for a candidate (concurrency/crash injection seam). */
  readonly onBeforeMessageWrite?: (message: Message, moved: boolean) => void;
}

const inFlightByStore = new WeakMap<object, Set<string>>();

function claimInFlightMessage(store: MsgStore, key: string): boolean {
  let active = inFlightByStore.get(store as unknown as object);
  if (!active) {
    active = new Set<string>();
    inFlightByStore.set(store as unknown as object, active);
  }
  if (active.has(key)) return false;
  active.add(key);
  return true;
}

function releaseInFlightMessage(store: MsgStore, key: string): void {
  inFlightByStore.get(store as unknown as object)?.delete(key);
}

function findPostedStaleExpireId(store: MsgStore, provenanceKey: string): number | null {
  try {
    const db = (store as { db?: { query?: (sql: string) => { get: (...args: unknown[]) => unknown } } }).db;
    if (!db || typeof db.query !== 'function') return null;
    const row = db
      .query('SELECT p.message_id AS id FROM msg_provenance p JOIN msg_messages m ON m.id = p.message_id WHERE p.provenance_key = ?')
      .get(provenanceKey) as { id?: unknown } | null;
    return typeof row?.id === 'number' && row.id > 0 ? row.id : null;
  } catch {
    return null;
  }
}

function recordStaleExpireProvenance(store: MsgStore, provenanceKey: string, messageId: number): void {
  if (!Number.isInteger(messageId) || messageId <= 0) return;
  try {
    const db = (store as { db?: { query?: (sql: string) => { run: (...args: unknown[]) => void } } }).db;
    if (!db || typeof db.query !== 'function') return;
    db.query('INSERT OR IGNORE INTO msg_provenance(provenance_key, message_id) VALUES (?, ?)').run(provenanceKey, messageId);
  } catch {
    /* fail-open when provenance table is mocked/absent */
  }
}

function unackedMessagesFor(store: MsgStore, seat: string, limit: number): Message[] {
  const rows = store.list(seat, 0, limit, { includeAcked: false });
  return rows.filter((m) => store.explicitAck(seat, m.id) === null);
}

/** Count remaining 12h+ stale unacked non-crown hand-raise / steward-exception mails in `seat`'s inbox. */
export function countRemainingStaleUnacked(
  store: MsgStore,
  seat: string,
  now: Date,
  policy: MailStaleExpirePolicy = loadMailStaleExpirePolicy(),
): number {
  const canonical = canonicalSeatId(seat);
  const cutoffMs = policy.staleHours * 3_600_000;
  const rows = unackedMessagesFor(store, canonical, policy.maxPerSweep);
  let count = 0;
  for (const m of rows) {
    if (isCrownProtectedMail(m, policy)) continue;
    if (!isStaleRaiseOrException(m, policy)) continue;
    const createdMs = Date.parse(m.createdAt);
    if (!Number.isFinite(createdMs)) continue;
    if (now.getTime() - createdMs >= cutoffMs) count += 1;
  }
  return count;
}

/**
 * Sweep one coordinator's inbox for 12h+ stale hand-raise & steward-exception mail:
 * - Moved cell -> 1-line current-status reply + per-id ack (`done`).
 * - Stalled cell -> 1 steward card to `stewardSeat` + per-id ack (`done`).
 * - Crown original text & `crown-directive` mail -> strictly untouched.
 * - Never deletes any row from `MsgStore` (`deleted === 0`).
 * - Captures read failures (`readFailed`), write failures (`writeFailures`), concurrent overlaps
 *   (`skippedConcurrent`), and crash/restart reruns via persisted `msg_provenance` keys.
 */
export function sweepCoordinatorStaleMail(options: SweepCoordinatorStaleOptions): StaleExpireSweepReceipt {
  const policy = options.policy ?? loadMailStaleExpirePolicy();
  const seat = canonicalSeatId(options.seat);
  const cutoffMs = policy.staleHours * 3_600_000;

  let rows: Message[];
  try {
    rows = unackedMessagesFor(options.store, seat, policy.maxPerSweep);
  } catch (error) {
    const readError = error instanceof Error ? error.message : String(error);
    debug.log('mail-route.stale-expire', 'read-failed', { seat, error: readError.slice(0, 200) });
    return {
      seat,
      scanned: 0,
      repliedAndAcked: 0,
      stewardCards: 0,
      deleted: 0,
      excludedCrown: 0,
      skippedFresh: 0,
      skippedOtherKind: 0,
      skippedConcurrent: 0,
      writeFailures: 0,
      readFailed: true,
      readError,
      remainingStaleUnacked: 0,
      items: [{ msgId: 0, from: seat, to: seat, cellId: null, outcome: 'read-failed', error: readError }],
    };
  }

  let repliedAndAcked = 0;
  let stewardCards = 0;
  let excludedCrown = 0;
  let skippedFresh = 0;
  let skippedOtherKind = 0;
  let skippedConcurrent = 0;
  let writeFailures = 0;
  const items: StaleExpireItemReceipt[] = [];

  for (const message of rows) {
    if (isCrownProtectedMail(message, policy)) {
      excludedCrown += 1;
      items.push({ msgId: message.id, from: message.from, to: seat, cellId: extractCellIds(message.refs)[0] ?? null, outcome: 'excluded-crown' });
      continue;
    }
    if (!isStaleRaiseOrException(message, policy)) {
      skippedOtherKind += 1;
      items.push({ msgId: message.id, from: message.from, to: seat, cellId: extractCellIds(message.refs)[0] ?? null, outcome: 'skipped-kind' });
      continue;
    }
    const createdMs = Date.parse(message.createdAt);
    const ageMs = Number.isFinite(createdMs) ? options.now.getTime() - createdMs : -1;
    if (ageMs < cutoffMs) {
      skippedFresh += 1;
      items.push({ msgId: message.id, from: message.from, to: seat, cellId: extractCellIds(message.refs)[0] ?? null, outcome: 'skipped-fresh' });
      continue;
    }

    const cellIds = extractCellIds(message.refs);
    const primaryCell = cellIds[0] ?? null;
    const progress = primaryCell ? options.lookupCell(primaryCell, message) : null;
    const moved = Boolean(progress?.moved);
    const lockKey = `${seat}:${message.id}`;

    if (!claimInFlightMessage(options.store, lockKey)) {
      skippedConcurrent += 1;
      items.push({ msgId: message.id, from: message.from, to: seat, cellId: primaryCell, outcome: 'skipped-concurrent' });
      continue;
    }

    let postedId: number | undefined;
    try {
      options.onBeforeMessageWrite?.(message, moved);
      if (options.store.explicitAck(seat, message.id) === 'done') {
        skippedConcurrent += 1;
        items.push({ msgId: message.id, from: message.from, to: seat, cellId: primaryCell, outcome: 'skipped-concurrent' });
        continue;
      }

      const provenanceKey = `stale-expire:${seat}:${message.id}:${moved ? 'reply' : 'card'}`;
      const existingId = findPostedStaleExpireId(options.store, provenanceKey);
      const reusedExistingPost = existingId !== null;

      if (existingId !== null) {
        postedId = existingId;
      } else if (progress?.moved) {
        const reply = options.store.post(
          {
            from: seat,
            to: message.from,
            kind: 'report',
            needsAck: false,
            replyTo: message.id,
            body: `[12h+ 자동 정리] 칸 ${progress.cellId} 현재 상태: ${progress.statusLine}`,
            refs: ['stale-expire:moved', `stale-mail:${message.id}`, `cell:${progress.cellId}`],
          },
          { dedupe: false },
        );
        postedId = reply.id;
        recordStaleExpireProvenance(options.store, provenanceKey, reply.id);
      } else {
        const ageHours = Math.floor(ageMs / 3_600_000);
        const cellLabel = primaryCell ?? '미지정';
        const card = options.store.post(
          {
            from: seat,
            to: policy.stewardSeat,
            kind: 'steward-exception',
            needsAck: false,
            body: `[12h+ 정체 행정관 카드] ${seat} 우편 #${message.id} (${message.from} · ${ageHours}h 경과 · 칸 ${cellLabel}) 정체 — 확인 필요`,
            refs: [
              'stale-expire:stalled',
              `stale-mail:${message.id}`,
              'steward-card',
              ...(primaryCell ? [`cell:${primaryCell}`] : []),
            ],
          },
          { dedupe: false },
        );
        postedId = card.id;
        recordStaleExpireProvenance(options.store, provenanceKey, card.id);
      }

      options.store.ackMessage(seat, message.id, 'done');
      if (moved) {
        repliedAndAcked += 1;
        items.push({ msgId: message.id, from: message.from, to: seat, cellId: progress?.cellId ?? primaryCell, outcome: 'replied-and-acked', postedId, ...(reusedExistingPost ? { reusedExistingPost } : {}) });
      } else {
        stewardCards += 1;
        items.push({ msgId: message.id, from: message.from, to: seat, cellId: primaryCell, outcome: 'steward-carded', postedId, ...(reusedExistingPost ? { reusedExistingPost } : {}) });
      }
    } catch (error) {
      const writeError = error instanceof Error ? error.message : String(error);
      writeFailures += 1;
      items.push({
        msgId: message.id,
        from: message.from,
        to: seat,
        cellId: primaryCell,
        outcome: 'write-failed',
        error: writeError,
        ...(postedId !== undefined ? { postedId } : {}),
      });
      debug.log('mail-route.stale-expire', 'write-failed', { seat, msgId: message.id, error: writeError.slice(0, 200) });
    } finally {
      releaseInFlightMessage(options.store, lockKey);
    }
  }

  let remainingStaleUnacked = 0;
  try {
    remainingStaleUnacked = countRemainingStaleUnacked(options.store, seat, options.now, policy);
  } catch {
    remainingStaleUnacked = Math.max(0, writeFailures);
  }

  debug.log('mail-route.stale-expire', 'sweep', {
    seat,
    scanned: rows.length,
    repliedAndAcked,
    stewardCards,
    deleted: 0,
    excludedCrown,
    skippedFresh,
    skippedConcurrent,
    writeFailures,
    remainingStaleUnacked,
  });

  return {
    seat,
    scanned: rows.length,
    repliedAndAcked,
    stewardCards,
    deleted: 0,
    excludedCrown,
    skippedFresh,
    skippedOtherKind,
    skippedConcurrent,
    writeFailures,
    readFailed: false,
    remainingStaleUnacked,
    items,
  };
}

/**
 * Loop-agent `AgentBody` adapter so `tickAgent` executes `sweepCoordinatorStaleMail` identically across
 * both `legacy` and `graph` (`GRAPH_BODY_TICK`) engines.
 */
export function createStaleExpireAgentBody(deps: {
  readonly store: MsgStore;
  readonly seat: string;
  readonly policy?: MailStaleExpirePolicy;
  readonly lookupCell: (cellId: string, message: Message) => CellProgressState | null;
  readonly onSweep?: (receipt: StaleExpireSweepReceipt) => void;
}): AgentBody {
  const policy = deps.policy ?? loadMailStaleExpirePolicy();
  const seat = canonicalSeatId(deps.seat);

  return {
    observe(ctx): Observation {
      let staleCount = 0;
      let readErr: string | null = null;
      try {
        staleCount = countRemainingStaleUnacked(deps.store, seat, ctx.now, policy);
      } catch (error) {
        readErr = error instanceof Error ? error.message : String(error);
      }
      const subjects: Subject[] = staleCount > 0
        ? [{ id: `stale-inbox:${seat}`, kind: 'stale-coordinator-inbox', summary: `${seat} 12h+ 미ack ${staleCount}통` }]
        : [];
      return {
        kpi: staleCount,
        subjects,
        facts: readErr
          ? [`[read-failed] ${seat}: ${readErr}`]
          : [`${seat} 12h+ stale unacked raise/exception: ${staleCount}`],
      };
    },
    plan(obs): readonly PlannedAction[] {
      if ((obs.kpi ?? 0) === 0) return [];
      return [{ action: 'expire-stale', target: seat, why: `${seat} 12h+ stale unacked ${obs.kpi} -> sweep` }];
    },
    actions: {
      'expire-stale': {
        describe: '12h+ stale coordinator raise/exception sweep (moved->reply+ack · stalled->steward card+ack · crown excluded · delete 0)',
        run(target, ctx) {
          const receipt = sweepCoordinatorStaleMail({
            store: deps.store,
            seat: target,
            now: ctx.now,
            policy,
            lookupCell: deps.lookupCell,
          });
          deps.onSweep?.(receipt);
          return {
            ok: !receipt.readFailed && receipt.writeFailures === 0 && receipt.remainingStaleUnacked === 0 && receipt.deleted === 0,
            line: `replied+ack=${receipt.repliedAndAcked} cards=${receipt.stewardCards} crown=${receipt.excludedCrown} writeFail=${receipt.writeFailures} readFail=${receipt.readFailed ? 1 : 0} deleted=${receipt.deleted} remain=${receipt.remainingStaleUnacked}`,
            after: `remain:${receipt.remainingStaleUnacked}`,
          };
        },
      },
    },
  };
}

export interface ChecklistProgressEvent {
  readonly at: string;
  readonly by: string;
  readonly field: string;
  readonly to: unknown;
}

export interface AllCoordinatorsStaleSweepReceipt {
  readonly receipts: readonly StaleExpireSweepReceipt[];
  readonly repliedAndAcked: number;
  readonly stewardCards: number;
  readonly deleted: number;
  readonly excludedCrown: number;
  readonly skippedConcurrent: number;
  readonly writeFailures: number;
  readonly readFailures: number;
  readonly remainingStaleUnacked: number;
  readonly line: string;
}

/**
 * Pure: resolve whether a referenced cell moved since `message.createdAt` from checklist history events.
 * Returns `moved: true` if the cell is already green/done or saw a post-mail progress write; `null` when stalled.
 */
export function checklistCellProgress(
  cellId: string,
  message: Pick<Message, 'createdAt'>,
  historyOf: (id: string) => readonly ChecklistProgressEvent[],
): CellProgressState | null {
  let events: readonly ChecklistProgressEvent[];
  try {
    events = historyOf(cellId);
  } catch {
    return null;
  }
  if (!events.length) return null;
  const latestStatus = [...events].reverse().find((e) => e.field === 'status');
  if (latestStatus && (latestStatus.to === 'green' || latestStatus.to === 'done')) {
    return { cellId, moved: true, statusLine: `status ${String(latestStatus.to)} by ${latestStatus.by}` };
  }
  const sinceMs = Date.parse(message.createdAt);
  if (!Number.isFinite(sinceMs)) return null;
  const movedEvent = [...events]
    .reverse()
    .find((e) => Date.parse(e.at) > sinceMs && e.field !== 'add');
  if (!movedEvent) return null;
  const toLabel =
    typeof movedEvent.to === 'string' || typeof movedEvent.to === 'number' || typeof movedEvent.to === 'boolean'
      ? String(movedEvent.to)
      : movedEvent.to && typeof movedEvent.to === 'object' && 'seat' in movedEvent.to && typeof (movedEvent.to as { seat?: unknown }).seat === 'string'
        ? (movedEvent.to as { seat: string }).seat
        : JSON.stringify(movedEvent.to ?? '');
  return {
    cellId,
    moved: true,
    statusLine: `${movedEvent.field} -> ${toLabel} by ${movedEvent.by}`,
  };
}

/** Sweep every declared coordinator in `policy.coordinators` for 12h+ stale hand-raise / steward-exception mail. */
export function sweepAllCoordinatorsStaleMail(options: {
  readonly store: MsgStore;
  readonly now: Date;
  readonly policy?: MailStaleExpirePolicy;
  readonly lookupCell: (cellId: string, message: Message) => CellProgressState | null;
}): AllCoordinatorsStaleSweepReceipt {
  const policy = options.policy ?? loadMailStaleExpirePolicy();
  const receipts: StaleExpireSweepReceipt[] = [];
  for (const coordinator of policy.coordinators) {
    receipts.push(
      sweepCoordinatorStaleMail({
        store: options.store,
        seat: coordinator,
        now: options.now,
        policy,
        lookupCell: options.lookupCell,
      }),
    );
  }
  const repliedAndAcked = receipts.reduce((sum, r) => sum + r.repliedAndAcked, 0);
  const stewardCards = receipts.reduce((sum, r) => sum + r.stewardCards, 0);
  const deleted = receipts.reduce((sum, r) => sum + r.deleted, 0);
  const excludedCrown = receipts.reduce((sum, r) => sum + r.excludedCrown, 0);
  const skippedConcurrent = receipts.reduce((sum, r) => sum + r.skippedConcurrent, 0);
  const writeFailures = receipts.reduce((sum, r) => sum + r.writeFailures, 0);
  const readFailures = receipts.filter((r) => r.readFailed).length;
  const remainingStaleUnacked = receipts.reduce((sum, r) => sum + r.remainingStaleUnacked, 0);
  const line =
    repliedAndAcked + stewardCards + writeFailures + readFailures > 0
      ? `stale-expire ${policy.staleHours}h+: reply+ack=${repliedAndAcked} · cards=${stewardCards} · deleted=${deleted} · writeFail=${writeFailures} · readFail=${readFailures} · remain=${remainingStaleUnacked}`
      : `stale-expire ${policy.staleHours}h+: 0 moved/stalled (crown=${excludedCrown})`;
  return {
    receipts,
    repliedAndAcked,
    stewardCards,
    deleted,
    excludedCrown,
    skippedConcurrent,
    writeFailures,
    readFailures,
    remainingStaleUnacked,
    line,
  };
}

/** Live wiring for steward HQ / `eln msg hand beacon`: memoized checklist lookup + fail-open sweep across coordinators. */
export function liveSweepCoordinatorStaleMail(store: MsgStore, now: Date = new Date()): AllCoordinatorsStaleSweepReceipt {
  const policy = loadMailStaleExpirePolicy();
  const memo = new Map<string, readonly ChecklistProgressEvent[]>();
  const historyOf = (cellId: string): readonly ChecklistProgressEvent[] => {
    if (!memo.has(cellId)) {
      try {
        const cl = require('../../release-loop/checklist.js') as typeof import('../../release-loop/checklist.js');
        memo.set(cellId, cl.checklistHistory(cellId));
      } catch {
        memo.set(cellId, []);
      }
    }
    return memo.get(cellId)!;
  };
  return sweepAllCoordinatorsStaleMail({
    store,
    now,
    policy,
    lookupCell: (cellId, message) => checklistCellProgress(cellId, message, historyOf),
  });
}
