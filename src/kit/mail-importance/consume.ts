// MAIL-INFO-AUTO-CONSUME (0.4.3 P0 · 대표 12-01 16:2x «MAIL-INFO-AUTO-CONSUME 바로 진행해주세요») — which mail needs an ack.
//
// S: 12-01 hand inboxes held 163 (HAND-AGY-1) · 89 · 72 · 54 unacked rows, mostly ORCHESTRATOR info · DSP report · bulletin.
//    The ack contract asked for a human-style ack on information, so the 7 TC requests in HAND-AGY-1 were buried.
// C: one ack duty for every kind — a typed-in report stays «unread» forever because nobody runs `eln msg ack` for it.
// Q: which mail does the recipient owe an ack, and when is the rest «consumed»?
// A: graphs/policies/mail-importance.yaml `consume:` ⊕ these pure functions — ack_required kinds always need the ack ·
//    consume_on_delivery kinds are consumed by a delivered/seen receipt (the receipt writer writes the compat ack row) ·
//    other kinds do not require an ack, regardless of intent or needsAck.
//
// 세 얼굴: 관측 = `eln msg list --to <seat> --all` shows each row's state (unread · consumed · acked · done) · `msg consume-backlog`
//          dry-run table / 판단 근거 = mail-importance.yaml consume: / 수복과 인계 = backlog undo file restores the rows ·
//          an unreadable policy = the defaults below.
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { MAIL_IMPORTANCE_PATH } from './index.js';

export interface MailConsumePolicy {
  readonly ackRequiredKinds: readonly string[];
  readonly consumeOnDeliveryKinds: readonly string[];
  readonly consumeStates: readonly string[];
}

/** The values the YAML ships with — used when the file or its `consume:` block is missing or unreadable. */
export const MAIL_CONSUME_DEFAULTS: MailConsumePolicy = {
  ackRequiredKinds: ['request'],
  consumeOnDeliveryKinds: ['info', 'report', 'announce', 'bulletin', 'reminder', 'event', 'status', 'progress', 'memo', 'question', 'ask', 'coord'],
  consumeStates: ['delivered', 'seen'],
};

const KIND = /^[a-z0-9_-]{1,40}$/u;
const kinds = (v: unknown, d: readonly string[]): readonly string[] =>
  Array.isArray(v) && v.every(x => typeof x === 'string') ? v.map(x => x.trim().toLowerCase()).filter(x => KIND.test(x)) : d;

export function parseMailConsume(text: string): MailConsumePolicy {
  const root = (parse(text) ?? {}) as Record<string, unknown>;
  const c = (root.consume && typeof root.consume === 'object' ? root.consume : {}) as Record<string, unknown>;
  const d = MAIL_CONSUME_DEFAULTS;
  return {
    ackRequiredKinds: kinds(c.ack_required_kinds, d.ackRequiredKinds),
    consumeOnDeliveryKinds: kinds(c.consume_on_delivery_kinds, d.consumeOnDeliveryKinds),
    consumeStates: kinds(c.consume_states, d.consumeStates),
  };
}

let cache: { at: number; policy: MailConsumePolicy } | null = null;
/** The policy (cached 60 s · fail-open to the defaults). */
export function loadMailConsume(path: string = MAIL_IMPORTANCE_PATH, nowMs = Date.now()): MailConsumePolicy {
  if (path === MAIL_IMPORTANCE_PATH && cache && nowMs - cache.at < 60_000) return cache.policy;
  let policy = MAIL_CONSUME_DEFAULTS;
  try { policy = parseMailConsume(readFileSync(path, 'utf8')); } catch { policy = MAIL_CONSUME_DEFAULTS; }
  if (path === MAIL_IMPORTANCE_PATH) cache = { at: nowMs, policy };
  return policy;
}
export function resetMailConsumeCacheForTest(): void { cache = null; }

export interface ConsumeMail {
  readonly kind?: string | null;
  readonly intent?: string | null;
  readonly needsAck?: boolean | number | null;
}

/** Pure: does the recipient owe this mail an ack (accepted · rejected · done · `eln msg ack`)? */
export function mailAckRequired(mail: ConsumeMail, policy: MailConsumePolicy = loadMailConsume()): boolean {
  const kind = (mail.kind ?? '').trim().toLowerCase();
  return policy.ackRequiredKinds.includes(kind);
}

/**
 * Pure: does a receipt in `state` consume this mail (write the compat ack row without an ack)? Only the kinds NAMED on
 * consume_on_delivery_kinds — a kindless post is conversation and keeps the old rule (consumed by `seen`, i.e. taken into a
 * turn, never by a queue's `delivered`), so a seat that restarts with it still queued does not lose it.
 */
export function receiptConsumes(mail: ConsumeMail, state: string, policy: MailConsumePolicy = loadMailConsume()): boolean {
  const kind = (mail.kind ?? '').trim().toLowerCase();
  return policy.consumeStates.includes(state) && policy.consumeOnDeliveryKinds.includes(kind) && !mailAckRequired(mail, policy);
}

/**
 * The SQL twin of {@link mailAckRequired} over `msg_messages` alias `m` — for counts and pages that must not filter in JS.
 * Kinds are validated literals (KIND), never caller text. Columns absent in an old ledger read as NULL.
 */
export function ackRequiredSql(_cols: { intent: boolean; needsAck: boolean }, policy: MailConsumePolicy = loadMailConsume()): string {
  const list = (xs: readonly string[]) => xs.length ? xs.map(x => `'${x}'`).join(', ') : "''";
  const kind = "lower(trim(COALESCE(m.kind, '')))";
  return `${kind} IN (${list(policy.ackRequiredKinds)})`;
}

/** SQL over alias `m`: the mail a delivery receipt consumes — a NAMED consume-on-delivery kind that owes no ack. */
export function consumedByDeliverySql(cols: { intent: boolean; needsAck: boolean }, policy: MailConsumePolicy = loadMailConsume()): string {
  const list = policy.consumeOnDeliveryKinds.length ? policy.consumeOnDeliveryKinds.map(x => `'${x}'`).join(', ') : "''";
  return `(lower(trim(COALESCE(m.kind, ''))) IN (${list}) AND NOT ${ackRequiredSql(cols, policy)})`;
}
