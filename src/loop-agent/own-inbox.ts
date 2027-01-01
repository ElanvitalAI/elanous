import { tickHasTime, tickRead, tickTimeoutMs, withTickSlice, TickBudgetExpired, type PhaseClock } from '../kit/tick-clock/index.js';
// LOOP-TAB-PARITY · 첫 걸음(COS) — a loop agent's OWN inbox, read and answered like a tab's (대표 11-30 07:5x «COS 도 탭처럼 루프
// 에이전트와 소통할 수 있는지 갭 확인하고 진행»). The one shared door every carded loop agent's tick already passes (`eln loop agent
// <id> tick` → this) — no agent-specific TS: COS (the OP chief of staff) is its first user, DSP · TRAIN-MANAGER ·
// RUN-DOCTOR · RELEASE-ROCKET ride the same door.
//
// S: measured 11-30 (seat-state/OP/evidence/20261130/LOOP-TAB-PARITY-COS-GAP.md): the steward answered its own mail (reply_to ·
//    11–22 s inside a tick) but left every receipt at `posted` (delivered · seen 0), acked nothing (its box stayed «unread»), wrote
//    nothing to the context bus, and sent a three-line reply whose action line contradicted its first line. Tabs: seen 89–99 %,
//    one line with an id, decisions and commitments on the bus.
// C: the receipt ledger (msg_receipts) is the tab's «read» signal and `seen` writes the compat ack row (§4c) — the door only has
//    to call it at the right moments. The bus already has typed items (decision · commitment) and an idempotency key.
// A: per pending mail (to the agent's address · not answered by it · newest 6 h · ✋ excluded — the agent's body owns ✋):
//    `delivered` when read → the voice judges → ONE line `<reply> · 근거 msg:<id>` (reply_to) → `seen` (= ack) → an answered
//    decision request = one bus `decision` · an answered request with a done condition = one bus `commitment` (owner = the agent ·
//    done-when = the request's) in the L0's space. A voice that throws leaves the mail `delivered` (the next tick answers it).
//
// 세 얼굴: 관측 = the receipts (`eln msg receipts <id>`) ⊕ the reply row ⊕ the bus item (key own-inbox:<addr>:<id>) ⊕ the tick
//   report's `inbox` field / 판단 근거 = the voice (card ⊕ soul ⊕ body facts) · intent/doneWhen fields only (never the text) /
//   수복과 인계 = fail-soft per step (a receipt or bus failure never blocks the reply · an unanswered mail stays pending).
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { orderRef } from '../msg/order-doors.js';
import { canonicalMessageAddress } from '../msg/msg-address.js';
import type { MessageEnvelope } from '../msg/msg-envelope.js';
import type { ReceiptInput } from '../msg/msg-receipts.js';
import type { Message, MsgStore } from '../msg/msg-store.js';
import { currentAddressOf, FORWARDED_FROM_REF, oldAddressesOf, readMailAddressBook } from '../kit/mail-door/addresses.js';
import { REROUTED_FROM_REF } from '../msg/op-machine-digest.js';
import { readPrescriptionMailPolicy } from '../kit/mail-door/prescription-mail.js';
import { ELAN_TALK_HELD, ELAN_TALK_RX, ELAN_TALK_SURFACE, isElanTalk } from '../policy/rules.js';
import type { VoiceMessage } from './runtime.js';

/** Mail older than this is not answered by the door (a stale question is the L0's). */
export const OWN_INBOX_LOOKBACK_MS = 6 * 3_600_000; // not-policy: the door's window, unchanged from the v2 shell (live.ts mailInbox)
/** The own-inbox door's knobs — ONE policy pack, `graphs/policies/own-inbox.yaml` (YAML-first · DSP-INBOX-BACKLOG-38:
 *  the cap bounds BUNDLED REPLIES — senders — per tick, not mails; the fetch window is the whole pending window the
 *  door groups per sender). Every carded loop agent's tick reads this door (COS · DSP · TRAIN-MANAGER · RUN-DOCTOR · RELEASE-ROCKET). */
export interface OwnInboxPolicy {
  /** Bundled replies per tick — one per sender; the voice is one LLM turn per bundled reply (was 5 answers/tick, per mail —
   *  one hand with many pending mails ate the whole tick's budget and left 38 unanswered, oldest 183 min). */
  readonly maxBundledRepliesPerTick: number;
  /** The pending window the door fetches before grouping per sender (the SQL LIMIT — the backlog one tick drains). */
  readonly pendingFetchMax: number;
  /** GUARDIAN-INBOX-BACKLOG: self-sent informational rows (the agent's own events · its replies routed back by an alias) marked seen per tick. */
  readonly selfInfoAckPerTick: number;
}
/** Fail-closed row — the SAME values as `graphs/policies/own-inbox.yaml` (a missing/unreadable/malformed pack never crashes the door). */
const OWN_INBOX_FAIL_CLOSED: OwnInboxPolicy = { maxBundledRepliesPerTick: 12, pendingFetchMax: 40, selfInfoAckPerTick: 200 };
export const ownInboxPolicyPath = (root = resolve(import.meta.dir, '../..')): string => join(root, 'graphs', 'policies', 'own-inbox.yaml');
/** Pure: parse the own-inbox policy pack — a malformed knob throws, no silent default (DSP-INBOX-BACKLOG-38 · YAML-SYSTEM). */
export function parseOwnInboxPolicy(text: string): OwnInboxPolicy {
  const y = (parseYaml(text) ?? {}) as { version?: unknown; max_bundled_replies_per_tick?: unknown; pending_fetch_max?: unknown; self_info_ack_per_tick?: unknown };
  if (y.version !== 1) throw new Error(`own-inbox policy pack: version must be 1 (got ${JSON.stringify(y.version)})`);
  const knob = (v: unknown, key: string): number => {
    if (typeof v !== 'number' || !Number.isInteger(v) || v < 1) throw new Error(`own-inbox policy pack: ${key} must be a positive integer (got ${JSON.stringify(v)})`);
    return v;
  };
  return { maxBundledRepliesPerTick: knob(y.max_bundled_replies_per_tick, 'max_bundled_replies_per_tick'), pendingFetchMax: knob(y.pending_fetch_max, 'pending_fetch_max'),
    selfInfoAckPerTick: y.self_info_ack_per_tick === undefined ? OWN_INBOX_FAIL_CLOSED.selfInfoAckPerTick : knob(y.self_info_ack_per_tick, 'self_info_ack_per_tick') };
}
/** Live: the door's knobs from `graphs/policies/own-inbox.yaml`, read fresh per tick; any failure (missing · unreadable ·
 *  malformed) fails closed to OWN_INBOX_FAIL_CLOSED — the same values as the pack — so the door never throws. */
export function loadOwnInboxPolicy(path = ownInboxPolicyPath()): OwnInboxPolicy {
  try { return parseOwnInboxPolicy(readFileSync(path, 'utf8')); } catch { return OWN_INBOX_FAIL_CLOSED; }
}
/** One reply line at most this long (tabs: 287–559 chars on average · LOOP-TAB-PARITY ⓓ). */
export const OWN_INBOX_REPLY_MAX = 700; // not-policy: a display bound

/** `withheld` (DSP-VOICE-REFUSAL-LOOP): the voice refused its role on every model — no reply is mailed; the mail is acked (the
 *  incident voice-refused:<agent> carries it) so the next tick does not ask again. */
/** `model` = the LLM that answered · null = no LLM thought (the «묶음» batched lane answers folded:false with model null) · absent =
 *  unknown (a door answer · a sim spy) — never read as «thought». */
export interface OwnInboxVoice { readonly reply: string; readonly refs: readonly string[]; readonly folded: boolean; readonly escalated?: boolean; readonly withheld?: boolean; readonly retryable?: boolean; readonly model?: string | null }

/** seat-turn renders each visible item as "- [P0 ]<id> <type> …". A citation in a body or refs carries no payload. */
export function mailDigestItemIds(text: string | null): Set<string> {
  const ids = new Set<string>();
  for (const line of text?.split('\n') ?? []) {
    const id = /^- (?:P0 )?(\S+) /.exec(line)?.[1];
    if (id) ids.add(id);
  }
  return ids;
}

/** ELAN-CONTEXT-RECEPTOR: did a named model actually think over what this turn carried? Unknown = no (no false «수용» claim). */
export const voiceThought = (v: OwnInboxVoice): boolean => !v.folded && !v.withheld && typeof v.model === 'string' && v.model.trim().length > 0;
export interface OwnInboxDeps {
  readonly aliases?: readonly string[];
  readonly address: string;
  readonly store: MsgStore;
  /** The L0 seat — its bus space receives the agent's decisions and commitments. */
  readonly l0: string;
  /** One voice turn on one mail (the shell: voiceAgent). */
  voice(msg: VoiceMessage): Promise<OwnInboxVoice>;
  /** One typed bus item (idempotent by key) — the shell: op-context-bus busPost in `space`. Absent = no bus writes. */
  bus?(item: { type: 'decision' | 'commitment' | 'status'; from: string; body: string; refs: string[]; key: string; owner?: string; due?: string; doneWhen?: string }, space: string): string | null;
  /** Close a commitment row on the bus when an order reply resolves it as done or blocked within its deadline. */
  busAck?(id: string, actor: string, space: string): boolean | void;
  readonly now: Date;
  readonly max?: number;
  readonly phases?: PhaseClock;
  readonly answerCursorFile?: string;
  readonly answerAfterId?: boolean;
  /** DSP-INBOX-DEAD-SINCE-1213 switch — false = the pre-fix pager (the cursor walk alone · sims prove the RED). Default head-first. */
  readonly answerHeadFirst?: boolean;
  /** The agent's bus digest for this tick (readOwnBus) — rides each voice turn as read-only context, like a tab's turn. */
  readonly context?: string | null;
  /** Explain an unowned order without invoking any executable door. */
  rejectionReply?(m: Message): DoorReply | null;
  /** GUARDIAN-CAPACITY-DOOR: the agent's declared doors (kit/mail-act-door) — a mail carrying a door ref is executed and answered
   *  here, before (and instead of) the voice · null = not a door mail (the voice answers). */
  door?(m: Message): Promise<DoorReply | null>;
}
/** A door's answer — a multi-line sheet (kept as lines, longer cap) with its refs. `retry` = the door could not finish (e.g. a fan-out
 *  row failed): no reply, no seen — the mail stays pending and the next tick runs the door again (its writes are idempotent). */
export interface DoorReply { readonly citeInRefsOnly?: boolean; readonly reply: string; readonly refs: readonly string[]; readonly retry?: boolean; readonly durableRetry?: boolean }

/** A durable door retry remains protected until its original mail is answered or acknowledged. */
export function isDurableInboxRetry(store: MsgStore, m: Message): boolean {
  return !!store.db.query('SELECT 1 FROM msg_inbox_durable_retries WHERE message_id = ? AND recipient = ?').get(m.id, m.to);
}

function rememberDurableInboxRetry(store: MsgStore, m: Message): void {
  store.db.query('INSERT OR IGNORE INTO msg_inbox_durable_retries(message_id, recipient) VALUES (?, ?)').run(m.id, m.to);
}
/** A door sheet (status) is longer than a one-line voice answer. */
export const OWN_INBOX_DOOR_REPLY_MAX = 3_000; // not-policy: a display bound
/** `contextRode` (ELAN-CONTEXT-RECEPTOR) = voice turns that carried the bus digest (`d.context`) and thought (not folded) — the
 *  receptor acks the bus only when a brain saw it. */
export interface OwnInboxReport { read: number; answered: number; seen: number; bus: string[]; failed: number[]; withheld?: number[]; deferred?: boolean; contextRode?: number }

const flat = (s: string): string => s.replace(/\s*\n+\s*/gu, ' · ').replace(/[ \t]+/gu, ' ').trim();
const cut = (s: string, n: number): string => (s.length <= n ? s : `${s.slice(0, n - 1)}…`);
const isHand = (m: Pick<Message, 'refs'>): boolean => (m.refs ?? []).some(r => r.startsWith('block:'));
/** COS 문 rows (another seat's mail the door moved here) are the agent body's queue, not a question to the agent. */
const isDoorRow = (m: Pick<Message, 'refs'>): boolean => (m.refs ?? []).some(r => r.startsWith('door-tier:'));

/** A question by its structured fields only (never the text): request · decision intent, or a request · question · decision kind. */
const QUESTION_SQL = `(m.intent IN ('request','decision') OR m.kind IN ('request','question','decision'))`;

// Read historical rows in place. Automation readers own mail at retired addresses,
// but kinds explicitly kept in that mailbox (e.g. ledger evidence) stay there.
export function replyAddresses(address: string, aliases: readonly string[] = []): string[] {
  const book = readMailAddressBook();
  const names = new Set([upSeat(address), ...aliases.map(upSeat), ...oldAddressesOf(address, book)]);
  for (const row of book.rows.values()) {
    if (row.automation && currentAddressOf(row.automation, book) === upSeat(address)) names.add(row.address);
  }
  return [...names].filter(Boolean);
}

export const INBOX_KIND_ALLOWED = `(m.recipient || ':' || lower(trim(coalesce(m.kind, '')))) NOT IN (SELECT value FROM json_each(?))`;

export function retainedKinds(addresses: readonly string[]): string {
  const book = readMailAddressBook();
  return JSON.stringify(addresses.slice(1).flatMap(a => (book.rows.get(a)?.passKinds ?? []).map(k => a + ':' + k)));
}

// The stored recipient owns receipts. Forwarded rows already have the canonical
// recipient, so only trust routing refs naming one of this reader's aliases.
export function viaAlias(address: string, m: Message, aliases?: readonly string[]): string {
  if (m.to !== address) return `via alias ${m.to} · `;
  for (const ref of m.refs ?? []) {
    for (const prefix of [FORWARDED_FROM_REF, REROUTED_FROM_REF]) {
      if (!ref.startsWith(prefix)) continue;
      const name = ref.slice(prefix.length);
      if (name !== address && replyAddresses(address, aliases).includes(name)) return `via alias ${name} · `;
    }
  }
  return '';
}

/** The mails the door owes an answer: to `address`, not from it, newest window, no reply from it yet, not a ✋,
 *  and not a tab's `reply` to an outbound message sent by `address` (prevents reply ping-pong; those are marked seen by `ackInboundReplies`). Pure read.
 *  LOOP-TAB-PARITY step 2 (SLA): questions first, newest first — a backlog never starves a fresh question (11-30: JUDGE-BUTLER read
 *  oldest-first and answered 0 of 131 questions inside 15 min); what falls out of the window is folded by `foldOwnBacklog`. */
export function pendingOwnMail(store: MsgStore, address: string, nowMs: number, max = loadOwnInboxPolicy().maxBundledRepliesPerTick,
  opts: { addresses?: readonly string[]; retryUnackedAnswers?: boolean; page?: InboxIdPage; afterId?: number } = {}): Message[] {
  const senders = readPrescriptionMailPolicy()?.requestDuty.senders ?? [];
  const ownAddresses = opts.addresses ?? replyAddresses(address);
  const shared = upSeat(address) === 'JUDGE-BUTLER' ? canonicalMessageAddress(address) : upSeat(address);
  const addresses = shared !== upSeat(address) ? [...new Set([...ownAddresses, shared])] : ownAddresses;
  const names = JSON.stringify(addresses);
  const sharedFilter = shared !== upSeat(address) ? `AND (m.recipient != ? OR EXISTS (SELECT 1 FROM json_each(CASE WHEN json_valid(m.refs_json) THEN m.refs_json ELSE '[]' END) WHERE value = 'voice:judge-butler'))` : '';
  let page = opts.page ?? tickInboxPage(store, addresses, opts.afterId, opts.afterId !== undefined);
  if (page) {
    const retries = store.db.query(`SELECT r.message_id AS id FROM msg_receipts r
      WHERE r.reason = 'request-cells:retry' AND r.recipient IN (SELECT value FROM json_each(?))
      AND NOT EXISTS (SELECT 1 FROM msg_message_acks k WHERE k.message_id = r.message_id AND k.recipient = r.recipient)
      ORDER BY r.id LIMIT ?`).all(names, max) as Array<{ id: number }>;
    page = { ...page, ids: [...new Set([...page.ids, ...retries.map(r => r.id)])] };
  }

  if (!tickHasTime()) return [];
  if (page) {
    const retries = store.db.query(`SELECT r.message_id AS id FROM msg_inbox_durable_retries r
      WHERE r.recipient IN (SELECT value FROM json_each(?))
        AND NOT EXISTS (SELECT 1 FROM msg_message_acks a WHERE a.message_id = r.message_id AND a.recipient = r.recipient)
        AND NOT EXISTS (SELECT 1 FROM msg_messages reply WHERE reply.reply_to = r.message_id AND reply.sender IN (SELECT value FROM json_each(?)))
      ORDER BY r.message_id ASC LIMIT ?`).all(names, names, max) as Array<{ id: number }>;
    page = { ...page, ids: [...new Set([...retries.map(r => r.id), ...page.ids])] };
  }
  const rows = store.db.query(`SELECT m.id FROM ${page ? inboxPageFrom : 'msg_messages m'} WHERE m.recipient IN (SELECT value FROM json_each(?))
    AND m.sender NOT IN (SELECT value FROM json_each(?)) AND (m.created_at >= ? OR EXISTS
      (SELECT 1 FROM msg_receipts retry WHERE retry.message_id = m.id AND retry.recipient = m.recipient AND retry.reason = 'request-cells:retry') OR EXISTS
      (SELECT 1 FROM msg_inbox_durable_retries retry WHERE retry.message_id = m.id AND retry.recipient = m.recipient))
    ${sharedFilter}
    AND ${INBOX_KIND_ALLOWED}
    AND (m.refs_json IS NULL OR (m.refs_json NOT LIKE '%"door-tier:%' AND m.refs_json NOT LIKE '%"block:%'))
    AND (m.refs_json IS NULL OR m.refs_json NOT LIKE ?)
    AND NOT EXISTS (SELECT 1 FROM msg_message_acks k WHERE k.message_id = m.id AND k.recipient = m.recipient)
    AND NOT (m.kind = 'reply' AND m.reply_to IS NOT NULL AND EXISTS (SELECT 1 FROM msg_messages orig WHERE orig.id = m.reply_to AND orig.sender IN (SELECT value FROM json_each(?))))
    ${opts.retryUnackedAnswers ? '' : 'AND NOT EXISTS (SELECT 1 FROM msg_messages r WHERE r.sender IN (SELECT value FROM json_each(?)) AND r.reply_to = m.id)'}
    ORDER BY CASE WHEN EXISTS (SELECT 1 FROM msg_inbox_durable_retries retry WHERE retry.message_id = m.id AND retry.recipient = m.recipient) THEN 0 ELSE 1 END,
      CASE WHEN m.from_kind = 'human' AND m.refs_json LIKE ? THEN 0 ELSE 1 END,
      CASE WHEN UPPER(TRIM(m.sender)) IN (SELECT value FROM json_each(?)) AND m.deadline_at IS NOT NULL AND (m.intent = 'request' OR m.kind = 'request') THEN 0 ELSE 1 END,
      CASE WHEN UPPER(TRIM(m.sender)) IN (SELECT value FROM json_each(?)) AND m.deadline_at IS NOT NULL AND (m.intent = 'request' OR m.kind = 'request') THEN m.deadline_at END ASC,
      CASE WHEN ${QUESTION_SQL} THEN 0 ELSE 1 END, m.id DESC LIMIT ?`)
    .all(...(page ? [JSON.stringify(page.ids)] : []), names, names, new Date(nowMs - OWN_INBOX_LOOKBACK_MS).toISOString(), ...(sharedFilter ? [shared] : []), retainedKinds(ownAddresses), `%"${ELAN_TALK_HELD}"%`, names, ...(opts.retryUnackedAnswers ? [] : [names]), `%"${ELAN_TALK_SURFACE}"%`, JSON.stringify(senders), JSON.stringify(senders), max) as Array<{ id: number }>;
  const pending: Message[] = [];
  for (const row of rows) {
    if (!tickHasTime()) break;
    const mail = store.getMessage(row.id);
    if (mail && !isHand(mail) && !isDoorRow(mail)) pending.push(mail);
  }
  return pending;
}

/** LOOP-TAB-PARITY: mark replies from tabs to `address`'s own outbound messages delivered → seen (acked) without sending a reply-to-reply. */
export function ackInboundReplies(store: MsgStore, address: string, nowMs: number, max = 40, page?: InboxIdPage, addresses = replyAddresses(address)): number {
  const names = JSON.stringify(addresses);
  let count = 0;
  try {
    page ??= tickInboxPage(store, addresses);
    if (!tickHasTime()) return count;
    const rows = store.db.query(`SELECT m.id, m.recipient FROM ${page ? inboxPageFrom : 'msg_messages m'} WHERE m.recipient IN (SELECT value FROM json_each(?))
    AND m.sender NOT IN (SELECT value FROM json_each(?)) AND m.created_at >= ?
    AND ${INBOX_KIND_ALLOWED}
      AND m.kind = 'reply' AND m.reply_to IS NOT NULL
      AND EXISTS (SELECT 1 FROM msg_messages orig WHERE orig.id = m.reply_to AND orig.sender IN (SELECT value FROM json_each(?)))
      AND NOT EXISTS (SELECT 1 FROM msg_message_acks k WHERE k.message_id = m.id AND k.recipient = m.recipient)
      ORDER BY m.id ASC LIMIT ?`)
      .all(...(page ? [JSON.stringify(page.ids)] : []), names, names, new Date(nowMs - OWN_INBOX_LOOKBACK_MS).toISOString(), retainedKinds(addresses), names, max) as Array<{ id: number; recipient: string }>;
    for (const r of rows) {
      if (!tickHasTime()) break;
      receipt(store, r.id, r.recipient, 'delivered');
      if (receipt(store, r.id, r.recipient, 'seen')) count += 1;
    }
  } catch { /* fail-soft */ }
  return count;
}

/** GUARDIAN-INBOX-BACKLOG (12-17 · GUARDIAN unread 1,524: GUARDIAN→GUARDIAN event 1,225 · reply 149 · since 12-02): a row the agent
 *  sent to ITSELF is never pending (pendingOwnMail · ackInboundReplies · the backlog disposer all read `sender != address`), so its own
 *  informational rows — the incident ledger's events to the owner that detected them, a reply that an alias routed back — stayed
 *  unread forever. Mark them delivered → seen (the compat ack), oldest first, at most `max` per tick (the 12-02 backlog drains over
 *  ticks · no bulk write). By structured fields only: intent info (or no intent and an informational kind) and not needs-ack — a
 *  self-sent request / decision / alert stays (it is a real ask the agent's body owns). Never throws. */
export function ackSelfInformational(store: MsgStore, address: string, max: number): number {
  let count = 0;
  try {
    if (!tickHasTime() || max < 1) return count;
    const rows = store.db.query(`SELECT m.id FROM msg_messages m WHERE m.recipient = ? AND m.sender = ?
      AND (m.intent = 'info' OR (m.intent IS NULL AND m.kind IN ('event','reply','incident','info','status','report','fact')))
      AND COALESCE(m.needs_ack, 0) = 0
      AND NOT EXISTS (SELECT 1 FROM msg_message_acks k WHERE k.message_id = m.id AND k.recipient = m.recipient)
      ORDER BY m.id ASC LIMIT ?`).all(address, address, max) as Array<{ id: number }>;
    for (const r of rows) {
      if (!tickHasTime()) break;
      receipt(store, r.id, address, 'delivered');
      if (receipt(store, r.id, address, 'seen')) count += 1;
    }
  } catch { /* fail-soft — the next tick tries again */ }
  return count;
}

/** The reply as one line that names the mail it answers (`근거 msg:<id>`). Pure. */
export function oneLineReply(reply: string, msgId: number): string {
  const line = flat(reply.replace(/\n— 근거: [^\n]*$/u, '')) || '(빈 답)';
  const cite = `근거 msg:${msgId}`;
  return line.includes(`msg:${msgId}`) ? cut(line, OWN_INBOX_REPLY_MAX) : `${cut(line, OWN_INBOX_REPLY_MAX - cite.length - 3)} · ${cite}`;
}

/** What an answered mail leaves on the bus — structured fields only. Pure.
 *  TM-ORDER-COMMITMENT-CLOSE: an order is a request with a done condition OR a deadline. The post gate gives every prescription
 *  sender's ask a reply duty and a deadline (graphs/policies/prescription-mail.yaml request_duty) but no done condition — those
 *  48 orders (12-17 21Z~) were acked with «확인한다» and left no commitment row, so nothing ever closed and OP had to re-ask. */
export function busItemFor(m: Pick<Message, 'intent' | 'kind' | 'doneWhen' | 'deadlineAt'>): 'decision' | 'commitment' | null {
  if (m.intent === 'decision' || m.kind === 'decision') return 'decision';
  if ((m.intent === 'request' || m.kind === 'request') && (m.doneWhen?.trim() || m.deadlineAt?.trim())) return 'commitment';
  return null;
}

const requestDoor = (m: Message) => m.intent === 'request' && m.needsAck ? orderRef(m.to, m.refs ?? []) : null;

/** One receipt path for fresh mail, hands and backlog. A receiver's own reply is evidence only for an unnamed request. */
export function recordInboxSeen(store: MsgStore, messageId: number, recipient: string, fold?: { reason: string; now: Date }): boolean {
  return store.recordReceipts(inboxReceipts(store, messageId, recipient, fold))[0]!.recorded;
}

function inboxReceipts(store: MsgStore, messageId: number, recipient: string, fold?: { reason: string; now: Date }): ReceiptInput[] {
  const base = { messageId, recipient, source: 'loop-agent' as const };
  const inputs: ReceiptInput[] = [{ ...base, state: 'seen', reason: fold?.reason }];
  const m = store.getMessage(messageId);
  if (m?.intent === 'request' && m.needsAck) {
    const ref = requestDoor(m);
    if (ref) {
      // A folded order missed its door, even if the receiver sent an inability reply.
      const stale = fold && fold.now.getTime() - Date.parse(m.createdAt) >= OWN_INBOX_LOOKBACK_MS;
      const reason = !ref.owned ? 'no-act-door' : stale ? 'stale-order' : 'act';
      inputs.push({ ...base, state: reason === 'act' ? 'accepted' : 'rejected', reason: `${fold ? `${fold.reason}:` : ''}${reason}:${ref.id}` });
    } else if (fold && m.refs?.some(r => /^(act|lever):/.test(r))) {
      // Leave it unread so a later pass can retry the decision when policy returns.
      throw new Error('order policy unavailable');
    } else if (store.db.query('SELECT 1 FROM msg_messages WHERE reply_to = ? AND sender = ? LIMIT 1').get(messageId, recipient)) {
      inputs.push({ ...base, state: 'accepted', reason: 'replied' });
    }
  }
  return inputs;
}

/** The commitment's done condition: the order's own, else the ordered action + reply contract — an action + result (done · verify/evidence) or
 *  blocked (reason) on the order's thread by its deadline. A read-only «확인한다» is not either, so the open row stays open. */
export function orderDoneWhen(m: Pick<Message, 'id' | 'doneWhen' | 'deadlineAt'> & { body?: string }): string {
  const explicit = m.doneWhen?.trim();
  if (explicit) return explicit;
  const action = m.body ? cut(flat(m.body), 160) : '';
  const due = m.deadlineAt?.trim() || '기한 내';
  const task = action ? `행동(${action})` : '행동';
  return `#${m.id} ${task}·결과(done · verify/근거) 또는 blocked(사유)를 --reply-to ${m.id} 로 ${due} 까지 회신`;
}

const READ_ONLY_ACK_RE = /미확인|확인한다|확인 중/u;
const VERIFY_EVIDENCE_RE = /\b(?:verify|verified|evidence|proof|receipt)\s*[:=·(]?\s*[^\s·()]+|근거\s*[:=·(]\s*[^\s·()]+/i;

/** Classify whether an order reply actually resolves the commitment as `done` or `blocked` (never bare `done` or a read-only ack). */
export function orderOutcomeOfReply(reply: string): 'done' | 'blocked' | null {
  const text = reply.trim();
  if (!text) return null;
  const blockedMatch = /\bblocked\b(?:\s*\(([^)]+)\)|\s*[:·]\s*(.+))?/i.exec(text);
  const doneMatch = /\bdone\b(?:\s*\(([^)]+)\)|\s*[:·]\s*(.+))?/i.exec(text);
  if (!blockedMatch && !doneMatch) return null;
  if (blockedMatch && !doneMatch) {
    const rawBlocked = blockedMatch[1] ?? blockedMatch[2] ?? text.slice(blockedMatch.index + blockedMatch[0].length);
    const reason = rawBlocked
      .replace(/\(#?\d+\)|(?<=^|\s)#\d+\b/g, '')
      .replace(/[·:()\s-]+/g, ' ')
      .trim();
    if (!reason || READ_ONLY_ACK_RE.test(reason)) return null;
    return 'blocked';
  }
  if (!doneMatch) return null;
  const rawDone = doneMatch[1] ?? doneMatch[2] ?? text.slice(doneMatch.index + doneMatch[0].length);
  const actionPart = rawDone
    .split(/·/)[0]!
    .replace(/\(#?\d+\)|(?<=^|\s)#\d+\b/g, '')
    .replace(/[·:()\s-]+/g, ' ')
    .trim();
  if (!actionPart || READ_ONLY_ACK_RE.test(actionPart)) return null;
  if (!VERIFY_EVIDENCE_RE.test(text)) return null;
  return 'done';
}

const receipt = (store: MsgStore, id: number, recipient: string, state: 'delivered' | 'seen'): boolean => {
  try { return state === 'seen' ? recordInboxSeen(store, id, recipient) : store.recordReceipt({ messageId: id, recipient, state, source: 'loop-agent' }).recorded; } catch { return false; }
};

/** Answer the agent's own inbox once (≤ max bundled replies per tick — one per sender). Never throws.
 *  DSP-INBOX-BACKLOG-38: same-hand bundling — every unanswered mail from ONE sender takes ONE voice turn and ONE
 *  reply that lists each item (reply_to the sender's oldest), so one hand cannot eat the whole per-tick budget. */
export async function answerOwnInbox(d: OwnInboxDeps): Promise<OwnInboxReport> {
  const out: OwnInboxReport = { read: 0, answered: 0, seen: 0, bus: [], failed: [] };
  if (!tickHasTime()) return { ...out, deferred: true };
  retryCommitmentPosts(d, out);
  let page: InboxIdPage | undefined;
  let mails: Message[] = [];
  const policy = loadOwnInboxPolicy();
  try {
    const addresses = replyAddresses(d.address, d.aliases);
    const cursor = readInboxCursor(d.answerCursorFile);
    const shared = upSeat(d.address) === 'JUDGE-BUTLER' ? canonicalMessageAddress(d.address) : upSeat(d.address);
    const pageAddresses = [...new Set([...addresses, shared])];
    page = d.answerAfterId || d.answerHeadFirst === false ? tickInboxPage(d.store, pageAddresses, cursor, d.answerAfterId)
      : answerInboxPage(d.store, pageAddresses, cursor, d.now.getTime());
    out.seen += ackInboundReplies(d.store, d.address, d.now.getTime(), d.answerAfterId ? page?.ids.length : undefined, page, addresses);
    out.seen += ackSelfInformational(d.store, d.address, policy.selfInfoAckPerTick);
    if (!tickHasTime()) return { ...out, deferred: true };
    mails = pendingOwnMail(d.store, d.address, d.now.getTime(), policy.pendingFetchMax + 1, { page, addresses });
  } catch { return out; }
  if (mails.length > policy.pendingFetchMax) { mails.pop(); out.deferred = true; }
  const cap = Math.max(1, d.max ?? policy.maxBundledRepliesPerTick);
  // Recover before routing: a lone outstanding pointer would otherwise take the single-mail voice path.
  const retries = new Map<number, { id: number; recipient: string; body: string; folded: boolean }>();
  if (mails.length) {
    try {
      const rows = d.store.db.query(`SELECT id, recipient, body, json_extract(refs_json, '$[1]') AS marker
        FROM msg_messages WHERE recipient IN (SELECT value FROM json_each(?)) AND sender = ? AND id > ?
          AND kind = 'reply' AND reply_to IS NOT NULL AND json_valid(refs_json)
          AND refs_json LIKE '%"own-inbox-bundle:%'`).all(JSON.stringify([...new Set(mails.map(m => m.from))]),
          upSeat(d.address) === 'JUDGE-BUTLER' ? canonicalMessageAddress(d.address) : d.address, Math.min(...mails.map(m => m.id))) as { id: number; recipient: string; body: string; marker: string }[];
      for (const row of rows) {
        const match = /^own-inbox-bundle:(folded|voiced):([0-9,]+)$/.exec(row.marker);
        if (!match) continue;
        const bundle = { ...row, folded: match[1] === 'folded' };
        for (const id of match[2]!.split(',')) retries.set(Number(id), bundle);
      }
    } catch { out.failed.push(...mails.map(m => m.id)); return out; }
  }
  // Keep each bundle on one route so its alias note applies to every message.
  const bySender = new Map<string, Message[]>();
  const prescription = readPrescriptionMailPolicy();
  for (const m of mails) {
    const bundle = retries.get(m.id);
    if (bundle && bundle.recipient === m.from) {
      if (!tickHasTime()) { out.deferred = true; break; }
      out.read++;
      finishBundleMail(d, m, bundle.id, { reply: bundle.body, folded: bundle.folded, refs: [] }, out, true);
      continue;
    }
    // DSP-INBOX-DEAD-SINCE-1213 r1: a reply-duty sender's request is answered on its own (reply_to each) — with or without a deadline
    const separate = requestDoor(m) || isElanTalk(m) || prescription?.requestDuty.senders.includes(m.from.trim().toUpperCase()) && (m.intent === 'request' || m.kind === 'request');
    const route = viaAlias(d.address, m, d.aliases);
    const key = separate ? `request:${m.id}` : `sender:${m.from}:${route}`;
    const g = bySender.get(key);
    if (g) g.push(m); else bySender.set(key, [m]);
  }
  let sent = 0;
  for (const g of bySender.values()) {
    if (sent >= cap || !tickHasTime()) { out.deferred = true; break; }
    sent += 1;
    if (g.length === 1) await answerOne(d, g[0]!, out);
    else await answerBundled(d, g, out);
  }
  if (!tickHasTime()) out.deferred = true;
  if (page && !out.deferred && !out.failed.length) {
    const last = page.ids.at(-1);
    if (!d.answerAfterId || last !== undefined) writeInboxCursor(d.answerCursorFile, d.answerAfterId || page.more ? last ?? 0 : 0);
    if (page.more) out.deferred = true;
  }
  return out;
}

/** A human turn takes the next slot. Keep the automatic turn queued if it can be served now. */
export async function runElanTalkFirst(store: MsgStore, address: string, now: Date, answer: () => Promise<number>): Promise<boolean> {
  let next: Message | undefined;
  try { next = pendingOwnMail(store, address, now.getTime(), 1)[0]; } catch { return false; }
  return !!next && isElanTalk(next) && (await answer()) > 0;
}

function inboxVoice(d: OwnInboxDeps, msg: VoiceMessage): Promise<OwnInboxVoice> {
  const turn = () => tickRead(Infinity, () => d.voice(msg));
  return d.phases ? d.phases.time('inbox.voice', turn) : turn();
}

function doorText(dr: DoorReply, id: number): string {
  const text = cut(dr.reply.trim(), OWN_INBOX_DOOR_REPLY_MAX);
  return dr.citeInRefsOnly ? text : `${text}\n근거 msg:${id}`;
}

/** The one-mail path (one pending mail from one sender): a door mail executes here; anything else takes one voice turn. */
async function answerOne(d: OwnInboxDeps, m: Message, out: OwnInboxReport): Promise<void> {
  out.read += 1;
  let dr: DoorReply | null = null;
  const ref = requestDoor(m);
  try { dr = ref?.owned === false ? d.rejectionReply?.(m) ?? null : await d.door?.(m) ?? null; }
  catch { if (ref) { out.failed.push(m.id); return; } }
  if (dr?.retry && dr.durableRetry) { try { rememberDurableInboxRetry(d.store, m); } catch { /* leave the mail unanswered */ } }
  if (!tickHasTime()) { out.deferred = true; return; }
  if (dr?.retry) { out.failed.push(m.id); return; }
  if (isDurableInboxRetry(d.store, m) && !dr) { out.failed.push(m.id); return; }

  // Without a namespace-specific explanation the rejection receipt stands alone.
  if (ref?.owned === false && !dr) {
    receipt(d.store, m.id, m.to, 'delivered');
    if (receipt(d.store, m.id, m.to, 'seen')) out.seen += 1;
    return;
  }
  const postReply = (reply: MessageEnvelope) => {
    if (ref) {
      const result = d.store.postOrderReply(reply, inboxReceipts(d.store, m.id, m.to));
      if (result.seen) out.seen += 1;
      return result.reply;
    }
    const posted = d.store.post(reply, { dedupe: false });
    if (postedReplyId(posted) !== null && receipt(d.store, m.id, m.to, 'seen')) out.seen += 1;
    return posted;
  };
  if (dr) {
    receipt(d.store, m.id, m.to, 'delivered');
    try {
      const text = doorText(dr, m.id);
      const posted = postReply({ from: d.address, to: m.from, body: viaAlias(d.address, m, d.aliases) + text, kind: 'reply', replyTo: m.id, refs: [...new Set([`msg:${m.id}`, ...dr.refs])].slice(0, 12) });
      if (postedReplyId(posted) === null) { out.failed.push(m.id); return; }
    } catch { out.failed.push(m.id); return; }
    out.answered += 1;
    return;
  }
  if (isElanTalk(m) && m.refs?.includes(ELAN_TALK_RX)) {
    // A prescription can execute only through its declared door, including after a policy change.
    out.failed.push(m.id);
    return;
  }
  // ELAN-CONTEXT-RECEPTOR: the digest rides until one turn thought over it — not every reply of the tick (12-19 probe: one bus line
  // echoed into 5 unrelated replies to 5 senders)
  const context = out.contextRode ? null : d.context;
  const body = context ? `${m.body}\n\n${context}` : m.body;
  let v: OwnInboxVoice;
  try { v = await inboxVoice(d, { id: m.id, from: m.from, body, at: m.createdAt, channel: 'mail', thread: `mail:${m.from}`, kind: m.intent ?? m.kind ?? null, priority: m.priority ?? null, refs: m.refs ?? [], rawBody: m.body }); }
  catch (e) {
    if (e instanceof TickBudgetExpired || !tickHasTime()) out.deferred = true;
    else { receipt(d.store, m.id, m.to, 'delivered'); out.failed.push(m.id); }
    return;
  }
  if (context && voiceThought(v)) out.contextRode = (out.contextRode ?? 0) + 1;
  if (!tickHasTime()) { out.deferred = true; return; }
  // Delivery can auto-ack informational mail; leave retryable action answers untouched.
  if (v.retryable) { out.failed.push(m.id); return; }
  // Some mail is auto-acked on delivery. Commit delivery only after a voice result.
  receipt(d.store, m.id, m.to, 'delivered');
  if (v.withheld) {
    // a refusal is never the answer — acked (not asked again next tick) · the incident is the follow-up
    try { d.store.ackMessage(m.to, m.id); } catch { /* the incident still carries it */ }
    (out.withheld ??= []).push(m.id);
    return;
  }
  let replyId: number | null;
  try {
    replyId = postedReplyId(postReply({ from: d.address, to: m.from, body: viaAlias(d.address, m, d.aliases) + oneLineReply(v.reply, m.id), kind: 'reply', replyTo: m.id,
      refs: [`msg:${m.id}`, ...v.refs.filter(r => r !== `mail:${m.id}`)].slice(0, 12) }));
  } catch { out.failed.push(m.id); return; }
  if (replyId === null) { out.failed.push(m.id); return; }
  out.answered += 1;
  busPost(d, m, replyId, v, out);
}

/** DSP-INBOX-BACKLOG-38 — same-hand bundling: every unanswered mail from ONE sender takes ONE voice turn and ONE
 *  reply that lists each item (reply_to the sender's oldest pending). Door mails still answer per mail — a door
 *  ref is an execution, not a question — and each answered mail still gets its own bus item and seen receipt. */
async function answerBundled(d: OwnInboxDeps, g: readonly Message[], out: OwnInboxReport): Promise<void> {
  const voiceMails: Message[] = [];
  for (const m of g) {
    if (!tickHasTime()) { out.deferred = true; return; }
    out.read += 1;
    let dr: DoorReply | null = null;
    try { dr = d.door ? await d.door(m) : null; } catch { dr = null; }
    if (dr?.retry && dr.durableRetry) { try { rememberDurableInboxRetry(d.store, m); } catch { /* leave the mail unanswered */ } }
    if (!tickHasTime()) { out.deferred = true; return; }
    if (dr?.retry) { out.failed.push(m.id); continue; }
    if (!dr && isDurableInboxRetry(d.store, m)) { out.failed.push(m.id); continue; }

    if (!dr) { voiceMails.push(m); continue; }
    receipt(d.store, m.id, m.to, 'delivered');
    try {
      const text = doorText(dr, m.id);
      const posted = d.store.post({ from: d.address, to: m.from, body: viaAlias(d.address, m, d.aliases) + text, kind: 'reply', replyTo: m.id, refs: [...new Set([`msg:${m.id}`, ...dr.refs])].slice(0, 12) }, { dedupe: false });
      if (postedReplyId(posted) === null) { out.failed.push(m.id); continue; }
    } catch { out.failed.push(m.id); continue; }
    out.answered += 1;
    if (receipt(d.store, m.id, m.to, 'seen')) out.seen += 1;
  }
  if (!voiceMails.length) return;
  const oldest = [...voiceMails].sort((a, b) => a.id - b.id)[0]!;
  const items = voiceMails.map(m => `msg:${m.id}: ${m.body}`).join('\n\n');
  const context = out.contextRode ? null : d.context;
  const body = context ? `${items}\n\n${context}` : items;
  const bundledRefs = [...new Set(voiceMails.flatMap(m => m.refs ?? []))];
  let v: OwnInboxVoice;
  try { v = await inboxVoice(d, { id: oldest.id, from: oldest.from, body, at: oldest.createdAt, channel: 'mail', thread: `mail:${oldest.from}`, kind: oldest.intent ?? oldest.kind ?? null, priority: oldest.priority ?? null, refs: bundledRefs, rawBody: items }); }
  catch (e) {
    if (e instanceof TickBudgetExpired || !tickHasTime()) out.deferred = true;
    else {
      for (const m of voiceMails) receipt(d.store, m.id, m.to, 'delivered');
      out.failed.push(...voiceMails.map(m => m.id));
    }
    return;
  }
  if (context && voiceThought(v)) out.contextRode = (out.contextRode ?? 0) + 1;
  if (!tickHasTime()) { out.deferred = true; return; }
  if (v.retryable) { out.failed.push(...voiceMails.map(m => m.id)); return; }
  if (v.withheld) {
    for (const m of voiceMails) receipt(d.store, m.id, m.to, 'delivered');
    // one refusal covers the sender's bundle — each mail is acked, none is mailed
    for (const m of voiceMails) {
      try { d.store.ackMessage(m.to, m.id); } catch { /* the incident still carries it */ }
      (out.withheld ??= []).push(m.id);
    }
    return;
  }
  // Persist exact membership with the answer, including ids beyond the 12 displayed refs.
  const marker = `own-inbox-bundle:${v.folded ? 'folded' : 'voiced'}:${voiceMails.filter(m => m.id !== oldest.id).map(m => m.id).join(',')}`;
  const itemRefs = [...new Set([`msg:${oldest.id}`, marker, ...voiceMails.map(m => `msg:${m.id}`), ...v.refs.filter(r => r !== `mail:${oldest.id}`)])];
  let replyId: number | null;
  try {
    replyId = postedReplyId(d.store.post({ from: d.address, to: oldest.from, body: viaAlias(d.address, oldest, d.aliases) + oneLineReply(v.reply, oldest.id), kind: 'reply', replyTo: oldest.id,
      refs: itemRefs.slice(0, 12) }, { dedupe: false }));
  } catch { out.failed.push(...voiceMails.map(m => m.id)); return; }
  if (replyId === null) { out.failed.push(...voiceMails.map(m => m.id)); return; }
  for (const m of voiceMails) finishBundleMail(d, m, replyId, v, out, m.id !== oldest.id);
}

function finishBundleMail(d: OwnInboxDeps, m: Message, replyId: number, v: OwnInboxVoice, out: OwnInboxReport, pointer: boolean): void {
  if (pointer) {
    try {
      const posted = d.store.post({ from: d.address, to: m.from, kind: 'reply', intent: 'info', needsAck: false, replyTo: m.id,
        body: `${viaAlias(d.address, m, d.aliases)}msg:${m.id} → Answered in bundled reply #${replyId}`, refs: [`msg:${m.id}`, `msg:${replyId}`] }, { dedupe: false });
      if (postedReplyId(posted) === null) { out.failed.push(m.id); return; }
    } catch { out.failed.push(m.id); return; }
  }
  // Even delivered can consume informational mail. Wait for the thread row before either receipt.
  receipt(d.store, m.id, m.to, 'delivered');
  if (receipt(d.store, m.id, m.to, 'seen')) out.seen += 1;
  out.answered++;
  busPost(d, m, replyId, v, out);
}

/** The answered mail's bus item (idempotent by key) — fail-soft: the reply is the fact, the bus item is context. */
/** COS-BUS-UNDEFINED-CONFLICT: the posted reply's row id — null when the store consumed the reply (reply-loop · receipt · wake doors
 *  return no row). A missing id never becomes «#undefined» / `msg:undefined` (the shared ref made every next decision «⚠ conflicts»). */
export function postedReplyId(r: { readonly id?: unknown } | object): number | null {
  const id = (r as { id?: unknown }).id;
  return typeof id === 'number' && id > 0 ? id : null;
}

function retryCommitmentPosts(d: OwnInboxDeps, out: OwnInboxReport): void {
  if (!d.bus) return;
  try {
    d.store.db.run('CREATE TABLE IF NOT EXISTS own_inbox_bus_outbox (key TEXT PRIMARY KEY, address TEXT NOT NULL, space TEXT NOT NULL, item TEXT NOT NULL)');
    const rows = d.store.db.query('SELECT key, space, item FROM own_inbox_bus_outbox WHERE address = ?').all(d.address) as { key: string; space: string; item: string }[];
    for (const row of rows) {
      try {
        const id = d.bus(JSON.parse(row.item), row.space);
        if (id) out.bus.push(`commitment:${id}`);
        d.store.db.run('DELETE FROM own_inbox_bus_outbox WHERE key = ?', [row.key]);
      } catch { /* retry next tick */ }
    }
  } catch { /* inbox remains available if the outbox cannot be read */ }
}

function busPost(d: OwnInboxDeps, m: Message, replyId: number | null, v: OwnInboxVoice, out: OwnInboxReport): void {
  const type = v.folded ? null : busItemFor(m);
  if (!type || !d.bus) return;
  const ans = replyId === null ? `${'답'} ${'접힘(우편 문이 소비)'}` : `${'답'} #${replyId}`;
  const head = type === 'decision' ? `${m.from} ${'결정 요청'} #${m.id} → ${d.address} ${ans}` : `${m.from} ${'요청'} #${m.id} → ${d.address} ${'맡음'} · ${ans}`;
  const item = { type, from: d.address, body: `${head}: ${cut(flat(v.reply), 300)}`, refs: replyId === null ? [`msg:${m.id}`] : [`msg:${m.id}`, `msg:${replyId}`], key: `own-inbox:${d.address}:${m.id}`,
    ...(type === 'commitment' ? { owner: d.address, ...(m.deadlineAt?.trim() ? { due: m.deadlineAt.trim() } : {}), doneWhen: orderDoneWhen(m) } : {}) };
  try {
    const id = d.bus(item, d.l0);
    if (id) {
      out.bus.push(`${type}:${id}`);
      if (type === 'commitment' && d.busAck) {
        const outcome = orderOutcomeOfReply(v.reply);
        const deadlineMs = m.deadlineAt ? Date.parse(m.deadlineAt) : NaN;
        const withinDeadline = !Number.isFinite(deadlineMs) || d.now.getTime() <= deadlineMs;
        if (outcome && withinDeadline) {
          try { d.busAck(id, d.address, d.l0); } catch { /* fail-soft: commitment row remains open */ }
        }
      }
    }
  } catch {
    if (type === 'commitment') {
      try {
        d.store.db.run('CREATE TABLE IF NOT EXISTS own_inbox_bus_outbox (key TEXT PRIMARY KEY, address TEXT NOT NULL, space TEXT NOT NULL, item TEXT NOT NULL)');
        d.store.db.run('INSERT OR REPLACE INTO own_inbox_bus_outbox (key, address, space, item) VALUES (?, ?, ?, ?)', [item.key, d.address, d.l0, JSON.stringify(item)]);
      } catch { out.failed.push(m.id); }
    }
  }
}

// ── COS-INBOX-BACKLOG: automatic disposition of informational/expired notices + same-shape folding + 처분 원장 ───────────

export interface InboxDispositionPolicy {
  readonly version: number;
  readonly unreadCap: number;
  readonly staleDoorAfterH: number;
  readonly maxPerRun: number;
  readonly tickScanRows: number;
  readonly tickMaxPerRun: number;
  readonly tickClassifySec: number;
  readonly tickDisposeSec: number;
  readonly keepPerShape: number;
  readonly infoKinds: readonly string[];
  readonly requestKinds: readonly string[];
  readonly voiceFoldRefs: readonly string[];
  readonly voiceFoldMarkers: readonly string[];
  readonly crownRefs: readonly string[];
  /** GUARDIAN-MAIL-NO-REPLY: senders whose request-shaped mail carries a reply duty (⊕ any needsAck request) — never folded silently. */
  readonly replyDutySenders: readonly string[];
  /** GUARDIAN-MAIL-NO-REPLY: «못 함» replies one disposition run may post (the rest wait for the next tick — they never eat the cap). */
  readonly replyDutyUnablePerRun: number;
}

export type BacklogDispositionCategory =
  | 'keep-crown'
  | 'keep-open-hand'
  | 'keep-request'
  | 'dispose-expired'
  | 'dispose-info'
  | 'dispose-voice-fold'
  | 'dispose-answered'
  | 'dispose-closed-hand'
  | 'fold-duplicate'
  | 'fold-cap-overflow'
  /** GUARDIAN-MAIL-NO-REPLY: a reply-duty request past the answer window — one «못 함 + 이유» reply, then seen. */
  | 'reply-duty-unable'
  /** GUARDIAN-MAIL-NO-REPLY: an agent's informational mail that only quotes 대표 (no crown field · ref · origin), past the window. */
  | 'dispose-crown-quote';

export interface DispositionGroupSummary {
  readonly shape: string;
  readonly sender: string;
  readonly kind: string;
  readonly keptId: number | null;
  readonly foldedCount: number;
  readonly category: BacklogDispositionCategory;
}

export interface DispositionLedgerEntry {
  readonly run: string;
  readonly at: string;
  readonly address: string;
  readonly aliases: readonly string[];
  readonly dryRun: boolean;
  /** Automatic ticks report the count of the bounded page. */
  readonly sampledUnread?: true;
  readonly beforeUnread: number;
  readonly afterUnread: number;
  readonly unreadCap: number;
  readonly scanned: number;
  readonly disposed: {
    readonly total: number;
    readonly expired: number;
    readonly infoAuto: number;
    readonly voiceFolded: number;
    readonly foldedDuplicates: number;
    readonly capOverflow: number;
    readonly closedHands: number;
    readonly answered: number;
    readonly replyDutyUnable?: number;
    readonly crownQuote?: number;
  };
  readonly kept: {
    readonly total: number;
    readonly requests: number;
    readonly openHands: number;
    readonly crown: number;
    /** GUARDIAN-MAIL-NO-REPLY: reply-duty requests inside the answer window — the door answers them this tick (never cap-folded). */
    readonly replyDuty?: number;
  };
  readonly deleted: 0;
  readonly groups: readonly DispositionGroupSummary[];
  readonly reasonPrefix: string;
  readonly undoCommand?: string;
}

export interface DisposeInboxDeps {
  /** GUARDIAN-MAIL-NO-REPLY: the pass's per-mail «못 함» budget (absent = policy reply_duty_unable_per_run). */
  readonly unableMax?: number;
  readonly address: string;
  readonly aliases?: readonly string[];
  readonly store: MsgStore;
  readonly now: Date;
  readonly policy?: InboxDispositionPolicy;
  readonly policyPath?: string;
  readonly unreadCap?: number;
  readonly keepPerShape?: number;
  readonly maxPerRun?: number;
  readonly staleDoorAfterH?: number;
  readonly dryRun?: boolean;
  readonly ledgerFile?: string;
  readonly cursorFile?: string;
  readonly tickPage?: InboxIdPage;
  readonly beforeUnread?: number;
  readonly undoCommand?: (run: string) => string;
}

export interface DisposeInboxReport {
  readonly ok: boolean;
  readonly error?: string;
  readonly entry?: DispositionLedgerEntry;
  readonly cursor?: number;
  readonly deferred?: boolean;
  readonly ledgerWritten: boolean;
  readonly ledgerWriteError?: string;
  /** GUARDIAN-MAIL-NO-REPLY: per-mail «못 함» replies this run posted — the fold step of the same pass spends only what is left. */
  readonly unableReplies?: number;
}

const upSeat = (s: string): string => s.trim().toUpperCase();
const low = (s: string | null | undefined): string => (s ?? '').trim().toLowerCase();
const repoRootDir = (): string => resolve(import.meta.dir, '../..');
const defaultDispositionPolicyPath = (): string => join(repoRootDir(), 'graphs', 'policies', 'inbox-backlog-disposition.yaml');

const parsePositiveInt = (v: unknown, name: string): number => {
  if (typeof v !== 'number' || !Number.isInteger(v) || v <= 0) throw new Error(`${name} must be a positive integer`);
  return v;
};

const parseStringList = (v: unknown, name: string): string[] => {
  if (!Array.isArray(v)) throw new Error(`${name} must be an array`);
  const out = v.filter((x): x is string => typeof x === 'string' && x.trim().length > 0).map(x => x.trim());
  if (!out.length) throw new Error(`${name} must be non-empty`);
  return out;
};

/** Load and validate graphs/policies/inbox-backlog-disposition.yaml. Fails closed on malformed policy. */
export function readInboxDispositionPolicy(policyPath = defaultDispositionPolicyPath()): InboxDispositionPolicy {
  const raw = parseYaml(readFileSync(policyPath, 'utf8')) as Record<string, unknown> | null;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('inbox disposition policy must be a YAML mapping');
  return {
    version: parsePositiveInt(raw.version, 'version'),
    unreadCap: parsePositiveInt(raw.unread_cap, 'unread_cap'),
    staleDoorAfterH: parsePositiveInt(raw.stale_door_after_h, 'stale_door_after_h'),
    maxPerRun: parsePositiveInt(raw.max_per_run, 'max_per_run'),
    tickScanRows: parsePositiveInt(raw.tick_scan_rows, 'tick_scan_rows'),
    tickMaxPerRun: parsePositiveInt(raw.tick_max_per_run, 'tick_max_per_run'),
    tickClassifySec: parsePositiveInt(raw.tick_classify_sec, 'tick_classify_sec'),
    tickDisposeSec: parsePositiveInt(raw.tick_dispose_sec, 'tick_dispose_sec'),
    keepPerShape: parsePositiveInt(raw.keep_per_shape, 'keep_per_shape'),
    infoKinds: parseStringList(raw.info_kinds, 'info_kinds').map(low),
    requestKinds: parseStringList(raw.request_kinds, 'request_kinds').map(low),
    voiceFoldRefs: parseStringList(raw.voice_fold_refs, 'voice_fold_refs').map(low),
    voiceFoldMarkers: parseStringList(raw.voice_fold_markers, 'voice_fold_markers'),
    crownRefs: parseStringList(raw.crown_refs, 'crown_refs').map(low),
    replyDutySenders: raw.reply_duty_senders === undefined ? DEFAULT_REPLY_DUTY_SENDERS : parseStringList(raw.reply_duty_senders, 'reply_duty_senders').map(upSeat),
    replyDutyUnablePerRun: raw.reply_duty_unable_per_run === undefined ? DEFAULT_REPLY_DUTY_UNABLE_PER_RUN : parsePositiveInt(raw.reply_duty_unable_per_run, 'reply_duty_unable_per_run'),
  };
}

/** Fail-closed defaults — the SAME values as graphs/policies/inbox-backlog-disposition.yaml (an older pack without the keys). */
const DEFAULT_REPLY_DUTY_SENDERS: readonly string[] = ['OP', 'DIRECTOR', 'CROWN'];
const DEFAULT_REPLY_DUTY_UNABLE_PER_RUN = 20;

/** GUARDIAN-MAIL-NO-REPLY: crown by a structured field only (crownDirective · delegated origin · human origin · crown ref) — the 대표
 *  emoji in an agent's body is a quote, not an origin. Pure. */
export function isCrownOriginInboxMail(
  m: Pick<Message, 'crownDirective' | 'origin' | 'refs' | 'body'>,
  crownRefs: readonly string[] = ['crown', 'crown-directive', 'delegated-by-crown'],
): boolean {
  return isCrownProtectedInboxMail({ ...m, body: '' }, crownRefs);
}

/** GUARDIAN-MAIL-NO-REPLY: a request-shaped mail (kind or intent in request_kinds) from a reply-duty sender (policy
 *  reply_duty_senders) — the sender waits for ONE line back. needsAck alone is not enough: the store defaults it true for every
 *  request/decision intent (SEAT-INBOX-PROTOCOL B1-A), so it would freeze every machine-sent ask out of the fold. Pure. */
export function isReplyDutyRequest(m: Pick<Message, 'from' | 'kind' | 'intent'>, policy: Pick<InboxDispositionPolicy, 'requestKinds' | 'replyDutySenders'>): boolean {
  const req = new Set(policy.requestKinds);
  if (!req.has(low(m.kind)) && !req.has(low(m.intent))) return false;
  return policy.replyDutySenders.includes(upSeat(m.from));
}

/** The one «못 함» line for a reply-duty request the answer door can no longer take (past its window). Pure. */
export function replyDutyUnableLine(address: string, m: Pick<Message, 'id' | 'createdAt' | 'deadlineAt'>, nowMs: number): string {
  const ageH = Math.max(0, Math.round((nowMs - Date.parse(m.createdAt)) / 3_600_000));
  const hours = Math.round(OWN_INBOX_LOOKBACK_MS / 3_600_000);
  const late = m.deadlineAt && Date.parse(m.deadlineAt) <= nowMs ? ` · 기한 ${m.deadlineAt.slice(0, 16)}Z 지남` : '';
  return `[${upSeat(address)} · 못 함] #${m.id} 받음 · 행동 없음 — 이유: 답 창 ${hours}시간을 넘겨(${ageH}시간 전${late}) 이 틱에 판단·실행하지 못함 · 아직 필요하면 새로 보내 주세요(다음 틱에 답합니다) · 근거 msg:${m.id}`;
}

/** Crown / human-origin mail is never auto-disposed or folded. Pure. */
export function isCrownProtectedInboxMail(
  m: Pick<Message, 'crownDirective' | 'origin' | 'refs' | 'body'>,
  crownRefs: readonly string[] = ['crown', 'crown-directive', 'delegated-by-crown'],
): boolean {
  if (m.crownDirective?.trim()) return true;
  if (m.origin?.delegatedByCrown === true) return true;
  if (m.origin?.kind === 'human') return true;
  const refSet = new Set(crownRefs.map(low));
  if ((m.refs ?? []).some(r => refSet.has(low(r)) || low(r).startsWith('crown:'))) return true;
  if (m.body.includes('\u{1F451}')) return true;
  return false;
}

/** Deterministic same-shape key (structured fields first + normalized body template) for folding duplicate mail. Pure. */
export function inboxShapeKey(m: Pick<Message, 'from' | 'kind' | 'intent' | 'refs' | 'body'>): string {
  const sender = upSeat(m.from);
  const kind = low(m.kind) || 'mail';
  const intent = low(m.intent) || 'none';
  const stablePrefixes = ['door-tier:', 'reason:', 'cause:', 'incident:', 'steward-mail:'];
  const stableRefs = (m.refs ?? [])
    .map(r => r.trim())
    .filter(r => stablePrefixes.some(p => low(r).startsWith(p)))
    .sort()
    .join(',');
  const normalizedBody = flat(m.body)
    .replace(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}[:.\d]*Z?/gu, 'TS')
    .replace(/\b\d{1,2}:\d{2}(?:[–-]\d{1,2}:\d{2})?\b/gu, 'TIME')
    .replace(/#\d+/gu, '#N')
    .replace(/\bblk-[a-z0-9-]+\b/giu, 'blk-X')
    .replace(/\bHAND-[A-Z0-9-]+\b/giu, 'HAND-X')
    .replace(/\b\d+\b/gu, 'N')
    .slice(0, 64);
  return `${sender}|${kind}|${intent}|${stableRefs}|${normalizedBody}`;
}

export interface InboxIdPage {
  readonly ids: readonly number[];
  readonly more: boolean;
}

/** Bound the index walk before applying filters. A LIMIT after the ack/reply
 * predicates can still walk the entire mailbox when most rows are ineligible. */
export function inboxIdPage(store: MsgStore, addresses: readonly string[], limit: number,
  direction: 'older' | 'newer', cursor?: number): InboxIdPage {
  const older = direction === 'older';
  const ids: number[] = [];
  const query = store.db.query(`SELECT id FROM msg_messages INDEXED BY idx_msg_messages_recipient_id
    WHERE recipient = ? AND id ${older ? '<' : '>'} ? ORDER BY id ${older ? 'DESC' : 'ASC'} LIMIT ?`);
  let more = false;
  for (const address of addresses) {
    if (!tickHasTime()) return { ids: [], more: true };
    const rows = query.all(address, cursor ?? (older ? Number.MAX_SAFE_INTEGER : 0), limit + 1) as Array<{ id: number }>;
    ids.push(...rows.map(row => row.id));
    more ||= rows.length > limit;
  }
  ids.sort(older ? (a, b) => b - a : (a, b) => a - b);
  return { ids: ids.slice(0, limit), more: more || ids.length > limit };
}

function tickInboxPage(store: MsgStore, addresses: readonly string[], cursor?: number, after = false): InboxIdPage | undefined {
  if (!after && !Number.isFinite(tickTimeoutMs(Infinity))) return undefined;
  const limit = readInboxDispositionPolicy().tickScanRows;
  if (after && cursor === undefined) {
    // Start with the newest window. Keep its high-water mark last so a completed pass resumes forward.
    const latest = inboxIdPage(store, addresses, limit, 'older');
    return { ids: [...latest.ids].reverse(), more: false };
  }
  return inboxIdPage(store, addresses, limit, after ? 'newer' : 'older', cursor);
}

/** DSP-INBOX-DEAD-SINCE-1213 (12-19 live: DSP answer cursor 290,379 · OP requests #442039…#442494 never read · last fold 12-13): the
 *  answer pager walked OLDER from its cursor one page a tick and returned to the head only after reaching the bottom of the box — with
 *  a deep box (DSP · 11-12 broadcasts onward) the walk sat far below the 6 h answer window for days while every fresh request waited
 *  above it, unseen. Now every tick reads the head page first; the cursor walk continues below the head only while it is still inside
 *  the answer window (a cursor whose mail is past the window, unknown, or above the head is a finished walk — the head alone). The
 *  returned page ends with the walk's last id, so the caller's cursor write keeps the walk going. Pure read · undefined = unbounded. */
export function answerInboxPage(store: MsgStore, address: string | readonly string[], cursor: number | undefined, nowMs: number): InboxIdPage | undefined {
  const addresses = typeof address === 'string' ? replyAddresses(address) : address;
  const head = tickInboxPage(store, addresses);
  if (!head) return undefined;
  const floor = head.ids.at(-1);
  if (!head.more || cursor === undefined || floor === undefined) return head;
  const from = Math.min(cursor, floor);
  let inWindow = false;
  try {
    const at = Date.parse(store.getMessage(from)?.createdAt ?? '');
    inWindow = Number.isFinite(at) && at >= nowMs - OWN_INBOX_LOOKBACK_MS;
  } catch { inWindow = false; }
  if (!inWindow || !tickHasTime()) return { ids: head.ids, more: false };
  const walk = tickInboxPage(store, addresses, from);
  if (!walk) return head;
  const seen = new Set(head.ids);
  return { ids: [...head.ids, ...walk.ids.filter(id => !seen.has(id))], more: walk.more };
}

export function readInboxCursor(path?: string): number | undefined {
  if (!path) return undefined;
  try {
    const cursor = Number(readFileSync(path, 'utf8'));
    if (Number.isSafeInteger(cursor) && cursor > 0) return cursor;
  } catch { /* first pass or unreadable checkpoint */ }
  return undefined;
}

export function writeInboxCursor(path: string | undefined, cursor: number): void {
  if (!path) return;
  try {
    mkdirSync(dirname(path), { recursive: true });
    const temp = `${path}.tmp.${process.pid}`;
    writeFileSync(temp, String(cursor));
    renameSync(temp, path);
  } catch { /* the receipts remain authoritative */ }
}

/** Drive candidate lookups by primary key, even when few candidates qualify. */
export const inboxPageFrom = 'json_each(?) AS candidate CROSS JOIN msg_messages m ON m.id = candidate.value';

/** Count all unacked inbound rows across `addresses` (excluding self-sent rows). Pure read. */
export function unackedInboxCount(store: MsgStore, addresses: readonly string[], page?: InboxIdPage): number {
  const uniq = [...new Set(addresses.map(upSeat).filter(Boolean))];
  if (!uniq.length) return 0;
  const marks = uniq.map(() => '?').join(',');
  const row = store.db.query(`SELECT COUNT(*) AS n FROM ${page ? inboxPageFrom : 'msg_messages m'}
    WHERE m.recipient IN (${marks}) AND m.sender NOT IN (${marks})
      AND ${INBOX_KIND_ALLOWED}
      AND NOT EXISTS (SELECT 1 FROM msg_message_acks k WHERE k.message_id = m.id AND k.recipient = m.recipient)`)
    .get(...(page ? [JSON.stringify(page.ids)] : []), ...uniq, ...uniq, retainedKinds(uniq)) as { n: number } | undefined;
  return row?.n ?? 0;
}

const isVoiceFoldNotice = (m: Pick<Message, 'refs' | 'body'>, policy: InboxDispositionPolicy): boolean => {
  const refSet = new Set(policy.voiceFoldRefs.map(low));
  if ((m.refs ?? []).some(r => refSet.has(low(r)))) return true;
  const lowerBody = m.body.toLowerCase();
  return policy.voiceFoldMarkers.some(marker => lowerBody.includes(marker.toLowerCase()));
};

const isExpiredInboxMail = (m: Pick<Message, 'expiresAt' | 'deadlineAt'>, nowMs: number): boolean => {
  if (m.expiresAt && Number.isFinite(Date.parse(m.expiresAt)) && Date.parse(m.expiresAt) <= nowMs) return true;
  if (m.deadlineAt && Number.isFinite(Date.parse(m.deadlineAt)) && Date.parse(m.deadlineAt) <= nowMs) return true;
  return false;
};

const isInformationalInboxMail = (m: Pick<Message, 'kind' | 'intent' | 'refs'>, policy: InboxDispositionPolicy): boolean => {
  if ((m.refs ?? []).some(r => low(r) === 'door-tier:routine')) return true;
  const kind = low(m.kind);
  const intent = low(m.intent);
  const reqSet = new Set(policy.requestKinds);
  if (reqSet.has(kind) || reqSet.has(intent)) return false;
  const infoSet = new Set(policy.infoKinds);
  return infoSet.has(kind) || infoSet.has(intent) || (!kind && !intent);
};

/** Fold same-shape pending messages, returning newest `keepPerShape` per shape and the folded older duplicates. Pure. */
export function foldSameShapeMessages(
  mails: readonly Message[],
  keepPerShape = 1,
): { kept: Message[]; folded: Array<{ mail: Message; keptId: number; shape: string }> } {
  const sorted = [...mails].sort((a, b) => b.id - a.id);
  const buckets = new Map<string, Message[]>();
  for (const m of sorted) {
    const key = inboxShapeKey(m);
    const list = buckets.get(key) ?? [];
    list.push(m);
    buckets.set(key, list);
  }
  const kept: Message[] = [];
  const folded: Array<{ mail: Message; keptId: number; shape: string }> = [];
  for (const [shape, list] of buckets) {
    const head = list.slice(0, keepPerShape);
    kept.push(...head);
    const repId = head[0]!.id;
    for (const dup of list.slice(keepPerShape)) folded.push({ mail: dup, keptId: repId, shape });
  }
  kept.sort((a, b) => b.id - a.id);
  return { kept, folded };
}

/**
 * COS-INBOX-BACKLOG: auto-dispose informational/voice-folded/expired notices, fold same-shape duplicate requests,
 * enforce `unreadCap` (default 50 from policy), keep crown & open ✋ untouched, delete 0 rows, and append a structured
 * JSONL 처분 원장 (disposition ledger) with exact reversible undo (`undoInboxDisposition`).
 */
export function disposeInboxBacklog(d: DisposeInboxDeps): DisposeInboxReport {
  if (!tickHasTime()) return { ok: false, error: 'tick budget exhausted', ledgerWritten: false };
  let policy: InboxDispositionPolicy;
  try { policy = d.policy ?? readInboxDispositionPolicy(d.policyPath); }
  catch (e) { return { ok: false, error: `policy: ${e instanceof Error ? e.message : String(e)}`, ledgerWritten: false }; }

  const unreadCap = d.unreadCap ?? policy.unreadCap;
  const keepPerShape = d.keepPerShape ?? policy.keepPerShape;
  const maxPerRun = d.maxPerRun ?? policy.maxPerRun;
  const classifyMax = d.tickPage ? Math.min(maxPerRun, policy.tickMaxPerRun) : maxPerRun;
  const staleDoorAfterH = d.staleDoorAfterH ?? policy.staleDoorAfterH;
  if (!Number.isInteger(unreadCap) || unreadCap <= 0) return { ok: false, error: 'unreadCap must be a positive integer', ledgerWritten: false };
  if (!Number.isInteger(keepPerShape) || keepPerShape <= 0) return { ok: false, error: 'keepPerShape must be a positive integer', ledgerWritten: false };
  if (!Number.isInteger(maxPerRun) || maxPerRun <= 0) return { ok: false, error: 'maxPerRun must be a positive integer', ledgerWritten: false };
  if (!Number.isInteger(staleDoorAfterH) || staleDoorAfterH <= 0) return { ok: false, error: 'staleDoorAfterH must be a positive integer', ledgerWritten: false };

  const primary = upSeat(d.address);
  if (!primary) return { ok: false, error: 'address must be non-empty', ledgerWritten: false };
  const addresses = replyAddresses(primary, d.aliases);
  const aliases = addresses.slice(1);
  const nowMs = d.now.getTime();
  const staleMs = staleDoorAfterH * 3_600_000;
  const run = `${d.now.toISOString().replace(/[-:]/gu, '').slice(0, 15).replace('T', '-')}-${primary.toLowerCase()}`;
  const reasonPrefix = `backlog-dispose:${run}`;
  const dryRun = d.dryRun === true;

  const beforeUnread = d.beforeUnread ?? unackedInboxCount(d.store, addresses, d.tickPage);
  if (!tickHasTime()) return { ok: false, error: 'tick budget exhausted', ledgerWritten: false, deferred: true };
  const marks = addresses.map(() => '?').join(',');
  const rawRows = d.store.db.query(`SELECT m.id,
      CASE WHEN EXISTS (SELECT 1 FROM msg_messages r WHERE r.reply_to = m.id AND r.sender IN (${marks})) THEN 1 ELSE 0 END AS answered
    FROM ${d.tickPage ? inboxPageFrom : 'msg_messages m'}
    WHERE m.recipient IN (${marks}) AND m.sender NOT IN (${marks})
      AND ${INBOX_KIND_ALLOWED}
      AND NOT EXISTS (SELECT 1 FROM msg_receipts retry WHERE retry.message_id = m.id AND retry.recipient = m.recipient AND retry.reason = 'request-cells:retry')
      AND NOT EXISTS (SELECT 1 FROM msg_message_acks k WHERE k.message_id = m.id AND k.recipient = m.recipient)
    ORDER BY m.id DESC LIMIT ?`)
    .all(...addresses, ...(d.tickPage ? [JSON.stringify(d.tickPage.ids)] : []), ...addresses, ...addresses, retainedKinds(addresses), d.tickPage ? classifyMax + 1 : classifyMax) as Array<{ id: number; answered: number }>;

  const hr = require('../msg/hand-raise-ladder.js') as typeof import('../msg/hand-raise-ladder.js');
  const toDispose: Array<{ mail: Message; category: BacklogDispositionCategory; shape: string; keptId: number | null }> = [];
  const activeRequests: Message[] = [];
  let keptCrown = 0;
  let keptOpenHands = 0;
  // GUARDIAN-MAIL-NO-REPLY (12-19): 80 old mails whose bodies only quoted 대표 were «crown», kept forever, and ate the whole cap
  // (requestBudget = 50 − 80 = 0) — every fresh OP request was cap-folded (seen, no reply) the tick it arrived, before the answer
  // door ran. Now: a reply-duty request inside the answer window is the door's (kept · never folded · outside the cap); past the
  // window it gets ONE «못 함 + 이유» reply, then seen; a 대표-quote info past the window folds; crown never eats the request budget.
  let keptReplyDuty = 0;
  let unableBudget = Math.min(policy.replyDutyUnablePerRun, d.unableMax ?? policy.replyDutyUnablePerRun);
  let unableReplies = 0;
  const windowMs = OWN_INBOX_LOOKBACK_MS;

  let scanned = 0;
  const classify = () => {
    for (const row of rawRows) {
      if (!tickHasTime() || scanned >= classifyMax) break;
      const m = d.store.getMessage(row.id);
      scanned += 1;
      if (!m) continue;
      if (row.answered !== 1 && isDurableInboxRetry(d.store, m)) { keptReplyDuty += 1; continue; }
      const shape = inboxShapeKey(m);
      const createdAtMs = Date.parse(m.createdAt);
      const inWindow = !Number.isFinite(createdAtMs) || nowMs - createdAtMs < windowMs;
      const replyDuty = row.answered !== 1 && !isHand(m) && isReplyDutyRequest(m, policy);
      const crownOrigin = isCrownOriginInboxMail(m, policy.crownRefs);
      if (crownOrigin || (isCrownProtectedInboxMail(m, policy.crownRefs) && (inWindow || (!replyDuty && !isInformationalInboxMail(m, policy))))) {
        keptCrown += 1;
        continue;
      }
      if (replyDuty) {
        if (inWindow) { keptReplyDuty += 1; continue; }
        if (unableBudget <= 0) { keptReplyDuty += 1; continue; }
        unableBudget -= 1;
        toDispose.push({ mail: m, category: 'reply-duty-unable', shape, keptId: null });
        continue;
      }
      if (isCrownProtectedInboxMail(m, policy.crownRefs)) {
        // a 대표 quote (no crown field) in old informational mail — folded like info, its own category in the ledger
        toDispose.push({ mail: m, category: 'dispose-crown-quote', shape, keptId: null });
        continue;
      }
      if (isHand(m)) {
        let closed = false;
        try { const h = hr.readHandMail(d.store, m.id); closed = !h || hr.handClosedOn(d.store, h) !== null; } catch { closed = false; }
        if (!closed) { keptOpenHands += 1; continue; }
        toDispose.push({ mail: m, category: 'dispose-closed-hand', shape, keptId: null });
        continue;
      }
      if (row.answered === 1) {
        toDispose.push({ mail: m, category: 'dispose-answered', shape, keptId: null });
        continue;
      }
      if (isExpiredInboxMail(m, nowMs)) {
        toDispose.push({ mail: m, category: 'dispose-expired', shape, keptId: null });
        continue;
      }
      if (isVoiceFoldNotice(m, policy)) {
        toDispose.push({ mail: m, category: 'dispose-voice-fold', shape, keptId: null });
        continue;
      }
      if (isInformationalInboxMail(m, policy)) {
        toDispose.push({ mail: m, category: 'dispose-info', shape, keptId: null });
        continue;
      }
      const createdMs = Date.parse(m.createdAt);
      if (Number.isFinite(createdMs) && nowMs - createdMs >= staleMs) {
        toDispose.push({ mail: m, category: 'dispose-expired', shape, keptId: null });
        continue;
      }
      activeRequests.push(m);
    }
  };
  if (d.tickPage) withTickSlice(policy.tickClassifySec * 1000, classify);
  else classify();
  if (!d.tickPage && scanned < rawRows.length) return { ok: false, error: 'tick budget exhausted', ledgerWritten: false };

  const { kept: uniqueRequests, folded: shapeDups } = foldSameShapeMessages(activeRequests, keepPerShape);
  for (const dup of shapeDups) {
    toDispose.push({ mail: dup.mail, category: 'fold-duplicate', shape: dup.shape, keptId: dup.keptId });
  }

  // Enforce unreadCap on remaining non-protected requests (newest unique requests kept first)
  // crown and reply-duty mail are never folded, so they never shrink the budget of the rest (GUARDIAN-MAIL-NO-REPLY)
  const requestBudget = Math.max(0, unreadCap - keptOpenHands);
  const keptRequests = uniqueRequests.slice(0, requestBudget);
  const overflowRequests = uniqueRequests.slice(requestBudget);
  for (const ov of overflowRequests) {
    toDispose.push({ mail: ov, category: 'fold-cap-overflow', shape: inboxShapeKey(ov), keptId: null });
  }

  const counts = {
    expired: 0,
    infoAuto: 0,
    voiceFolded: 0,
    foldedDuplicates: 0,
    capOverflow: 0,
    closedHands: 0,
    answered: 0,
    replyDutyUnable: 0,
    crownQuote: 0,
    total: 0,
  };
  const groupMap = new Map<string, { shape: string; sender: string; kind: string; keptId: number | null; foldedCount: number; category: BacklogDispositionCategory }>();

  let retryId = 0;
  for (const item of toDispose) {
    if (!tickHasTime()) {
      retryId = Math.max(retryId, item.mail.id);
      continue;
    }
    let applied = dryRun;
    if (!dryRun && item.category === 'reply-duty-unable') {
      // the reply first — a failed write leaves the mail unread (no seen) so the next tick retries; a reply already there = answered
      try {
        d.store.post({ from: primary, to: item.mail.from, kind: 'reply', replyTo: item.mail.id, refs: [`msg:${item.mail.id}`, `${reasonPrefix}:reply-duty-unable`],
          body: viaAlias(primary, item.mail, d.aliases) + replyDutyUnableLine(primary, item.mail, nowMs) }, { dedupe: false });
        unableReplies += 1;
      } catch { retryId = Math.max(retryId, item.mail.id); continue; }
    }
    if (!dryRun) {
      const reason = `${reasonPrefix}:${item.category}`;
      try {
        d.store.recordReceipt({ messageId: item.mail.id, recipient: upSeat(item.mail.to), state: 'delivered', source: 'loop-agent', reason });
        applied = recordInboxSeen(d.store, item.mail.id, upSeat(item.mail.to), { reason, now: d.now });
      } catch { applied = false; }
    }
    if (!applied) { retryId = Math.max(retryId, item.mail.id); continue; }
    counts.total += 1;
    if (item.category === 'dispose-expired') counts.expired += 1;
    else if (item.category === 'dispose-info') counts.infoAuto += 1;
    else if (item.category === 'dispose-voice-fold') counts.voiceFolded += 1;
    else if (item.category === 'fold-duplicate') counts.foldedDuplicates += 1;
    else if (item.category === 'fold-cap-overflow') counts.capOverflow += 1;
    else if (item.category === 'dispose-closed-hand') counts.closedHands += 1;
    else if (item.category === 'dispose-answered') counts.answered += 1;
    else if (item.category === 'reply-duty-unable') counts.replyDutyUnable += 1;
    else if (item.category === 'dispose-crown-quote') counts.crownQuote += 1;

    const gKey = `${item.category}::${item.shape}`;
    const prev = groupMap.get(gKey);
    if (prev) prev.foldedCount += 1;
    else groupMap.set(gKey, { shape: item.shape, sender: upSeat(item.mail.from), kind: low(item.mail.kind) || 'mail', keptId: item.keptId, foldedCount: 1, category: item.category });
  }

  const groups = [...groupMap.values()].sort((a, b) => b.foldedCount - a.foldedCount || a.shape.localeCompare(b.shape));
  const afterUnread = dryRun || d.tickPage ? Math.max(0, beforeUnread - counts.total) : unackedInboxCount(d.store, addresses);
  const undoCmd = d.undoCommand?.(run);
  const entry: DispositionLedgerEntry = {
    run,
    at: d.now.toISOString(),
    address: primary,
    aliases,
    dryRun,
    ...(d.tickPage ? { sampledUnread: true } : {}),
    beforeUnread,
    afterUnread,
    unreadCap,
    scanned,
    // the two GUARDIAN-MAIL-NO-REPLY counts appear only when used (older ledger readers see the same shape)
    disposed: (({ replyDutyUnable, crownQuote, ...base }) => ({ ...base, ...(replyDutyUnable ? { replyDutyUnable } : {}), ...(crownQuote ? { crownQuote } : {}) }))(counts),
    kept: {
      total: keptRequests.length + keptOpenHands + keptCrown + keptReplyDuty,
      requests: keptRequests.length,
      openHands: keptOpenHands,
      crown: keptCrown,
      ...(keptReplyDuty ? { replyDuty: keptReplyDuty } : {}),
    },
    deleted: 0,
    groups,
    reasonPrefix,
    ...(undoCmd ? { undoCommand: undoCmd } : {}),
  };

  let ledgerWritten = false;
  let ledgerWriteError: string | undefined;
  if (d.ledgerFile && !dryRun && counts.total > 0) {
    try {
      mkdirSync(dirname(d.ledgerFile), { recursive: true });
      appendFileSync(d.ledgerFile, `${JSON.stringify(entry)}\n`);
      ledgerWritten = true;
    } catch (e) {
      ledgerWriteError = e instanceof Error ? e.message : String(e);
    }
  }
  const deferred = Boolean(d.tickPage && (retryId || scanned < rawRows.length || d.tickPage.more));
  // The seek is exclusive. Leave a failed receipt eligible, even if older
  // receipts already succeeded. Those rows are skipped by their durable acks.
  const cursor = deferred ? Math.max(retryId ? retryId + 1 : 0,
    scanned < rawRows.length ? (rawRows[scanned - 1]?.id ?? (rawRows[0]?.id ?? 0) + 1) : d.tickPage?.ids.at(-1) ?? 0) : 0;
  if (d.tickPage && !dryRun) writeInboxCursor(d.cursorFile, cursor);
  return { ok: true, entry, ledgerWritten, unableReplies, ...(d.tickPage ? { deferred, cursor } : {}), ...(ledgerWriteError ? { ledgerWriteError } : {}) };
}

/** Reverse a `disposeInboxBacklog` run exactly: remove its loop-agent receipts and compat ack rows (0 messages deleted). */
export function undoInboxDisposition(store: MsgStore, run: string): { receipts: number; acks: number } {
  const prefix = `backlog-dispose:${run}:%`;
  const rows = store.db.query(`SELECT DISTINCT message_id AS id, recipient FROM msg_receipts WHERE source = 'loop-agent' AND reason LIKE ?`)
    .all(prefix) as Array<{ id: number; recipient: string }>;
  let acks = 0;
  for (const r of rows) {
    const other = store.db.query(`SELECT 1 FROM msg_receipts WHERE message_id = ? AND recipient = ? AND state IN ('seen','accepted','rejected','done') AND NOT (source = 'loop-agent' AND reason LIKE ?) LIMIT 1`)
      .get(r.id, r.recipient, prefix);
    if (!other) acks += store.db.query(`DELETE FROM msg_message_acks WHERE message_id = ? AND recipient = ? AND status = 'acked'`).run(r.id, r.recipient).changes;
  }
  const receipts = store.db.query(`DELETE FROM msg_receipts WHERE source = 'loop-agent' AND reason LIKE ?`).run(prefix).changes;
  return { receipts, acks };
}

/** Read disposition ledger JSONL entries (newest last). Pure read. */
export function readDispositionLedger(ledgerFile: string): DispositionLedgerEntry[] {
  if (!existsSync(ledgerFile)) return [];
  return readFileSync(ledgerFile, 'utf8')
    .split('\n')
    .filter(Boolean)
    .flatMap(line => {
      try { return [JSON.parse(line) as DispositionLedgerEntry]; }
      catch { return []; }
    });
}
