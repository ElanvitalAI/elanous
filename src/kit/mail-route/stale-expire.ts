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
  readonly outcome: 'replied-and-acked' | 'steward-carded' | 'excluded-crown' | 'skipped-fresh' | 'skipped-kind';
  readonly postedId?: number;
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
 * - Moved cell -> 1-line current-status reply + per-id `ackMessage(seat, id, 'done')`.
 * - Stalled cell -> 1 steward card to `policy.stewardSeat` + per-id `ackMessage(seat, id, 'done')`.
 * - Crown original text & `crown-directive` mail -> strictly untouched.
 * - Zero deletion from `MsgStore`.
 */
export function sweepCoordinatorStaleMail(options: SweepCoordinatorStaleOptions): StaleExpireSweepReceipt {
  const policy = options.policy ?? loadMailStaleExpirePolicy();
  const seat = canonicalSeatId(options.seat);
  const cutoffMs = policy.staleHours * 3_600_000;
  const rows = unackedMessagesFor(options.store, seat, policy.maxPerSweep);

  let repliedAndAcked = 0;
  let stewardCards = 0;
  let excludedCrown = 0;
  let skippedFresh = 0;
  let skippedOtherKind = 0;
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

    if (progress?.moved) {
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
      options.store.ackMessage(seat, message.id, 'done');
      repliedAndAcked += 1;
      items.push({ msgId: message.id, from: message.from, to: seat, cellId: progress.cellId, outcome: 'replied-and-acked', postedId: reply.id });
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
      options.store.ackMessage(seat, message.id, 'done');
      stewardCards += 1;
      items.push({ msgId: message.id, from: message.from, to: seat, cellId: primaryCell, outcome: 'steward-carded', postedId: card.id });
    }
  }

  const remainingStaleUnacked = countRemainingStaleUnacked(options.store, seat, options.now, policy);
  debug.log('mail-route.stale-expire', 'sweep', {
    seat,
    scanned: rows.length,
    repliedAndAcked,
    stewardCards,
    deleted: 0,
    excludedCrown,
    skippedFresh,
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
      const staleCount = countRemainingStaleUnacked(deps.store, seat, ctx.now, policy);
      const subjects: Subject[] = staleCount > 0
        ? [{ id: `stale-inbox:${seat}`, kind: 'stale-coordinator-inbox', summary: `${seat} 12h+ 미ack ${staleCount}통` }]
        : [];
      return {
        kpi: staleCount,
        subjects,
        facts: [`${seat} 12h+ stale unacked raise/exception: ${staleCount}`],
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
            ok: receipt.remainingStaleUnacked === 0 && receipt.deleted === 0,
            line: `replied+ack=${receipt.repliedAndAcked} cards=${receipt.stewardCards} crown=${receipt.excludedCrown} deleted=${receipt.deleted} remain=${receipt.remainingStaleUnacked}`,
            after: `remain:${receipt.remainingStaleUnacked}`,
          };
        },
      },
    },
  };
}
