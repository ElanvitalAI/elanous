import { tickHasTime, tickRead, tickTimeoutMs, withTickSlice, TickBudgetExpired, type PhaseClock } from '../kit/tick-clock/index.js';
// LOOP-TAB-PARITY step 2 (대표 11-30 10:2x «탭과 루프의 갭도 계속 좁혀라») — the whole own-inbox pass a loop agent's tick runs, the
// same for EVERY loop agent (v2 card · v3 kind runner · the guardian pulse): no agent-specific TS, the agent is named by its id and
// its agent.yaml (address · voices · L0 · space).
//
// S: after #40947 (the own-inbox door · COS first), measured 11-30 09:5x (scratchpad parity2/before-24h.txt): the door ran only on the
//    v2 card tick — GUARDIAN (pulse) answered 3 of 85 questions, JUDGE-BUTLER (kind runner · its own oldest-first inbox) 21 of 131 with
//    0 inside 15 min, receipts delivered/seen 0 for both · 1,800+ mails sat «unread» in loop boxes · no loop acked the context bus ·
//    a ✋ to a loop had no first responder (10 min → JUD) · loop mail carried English templates and lines without ids.
// C: the door exists (own-inbox.ts) — what was missing is (1) every loop tick passing it, (2) the backlog the door's 6 h window never
//    sees, (3) the bus read a tab's turn does, (4) the ✋ first response the COS body does for COS only.
// Q: what does one loop tick do so a tab cannot tell a loop agent from a tab by reading the ledgers?
// A: `runOwnInboxPass` = ① read the bus like a tab (own L0 space ⊕ HQ · items addressed to it · the same cursor door
//    seatBusDigests/ackSeatDigests) ② answer its own mail (own-inbox.ts · the digest rides as context) ③ give each open ✋ addressed
//    to it ONE outcome in the tick (its voice resolves it with the blocked seat as owner ⊕ a 30-min deadline, or escalates it up the
//    ladder with «판단 ⊕ 추천») ④ fold the backlog: old info = seen, answered = seen, an old unanswered question = ONE bundled
//    «창 밖 질문» note per sender, then seen — every fold row carries `reason: backlog-fold:<run>` and one undo line
//    (`eln loop agent <id> inbox undo <run>` deletes exactly those receipt and ack rows) ⑤ ack the bus cursor.
//
// 세 얼굴: 관측 = the pass report (tick JSON `inbox`) ⊕ receipts (source loop-agent) ⊕ the bus ack log (by = the address) ⊕ one bus
//   `status` per fold run (L0 space) ⊕ <agentHome>/inbox-fold.jsonl / 판단 근거 = structured fields only (intent · kind · refs ·
//   receipts) — the voice judges answers, never the fold / 수복과 인계 = fail-soft per step (a failed step never blocks the next) ·
//   a ✋ whose outcome fails stays open for the ladder's 10-min timer · the undo line reverses a fold.
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { Message, MsgStore } from '../msg/msg-store.js';
import { canonicalSeatId } from '../msg/msg-address.js';
import { formerTitles } from './organ-id.js';
import type { HandLadderDeps } from '../msg/hand-raise-ladder.js';
import type { SeatBusSpace } from '../op-context-bus/spaces.js';
import {
  answerOwnInbox, recordInboxSeen,
  disposeInboxBacklog,
  isCrownOriginInboxMail,
  isCrownProtectedInboxMail,
  isReplyDutyRequest,
  isDurableInboxRetry,
  replyDutyUnableLine,
  replyAddresses,
  retainedKinds,
  INBOX_KIND_ALLOWED,
  viaAlias,
  inboxIdPage,
  inboxPageFrom,
  type InboxIdPage,
  OWN_INBOX_LOOKBACK_MS,
  readInboxDispositionPolicy,
  readInboxCursor,
  writeInboxCursor,
  unackedInboxCount,
  type DisposeInboxReport,
  type OwnInboxDeps,
  type OwnInboxReport,
  type OwnInboxVoice,
  mailDigestItemIds,
  voiceThought,
} from './own-inbox.js';
import type { VoiceMessage } from './runtime.js';
import { loopVoiceLine } from './voice-line.js';

/** ✋ outcomes per tick (each is one voice turn). */
export const OWN_HANDS_MAX_PER_TICK = 3; // not-policy: same order as the door's 5 answers per tick
/** Fold rows per tick (a SQL scan · no LLM) — the 11-30 backlog (≈1,800) drains in a few ticks. */
export const OWN_FOLD_MAX_PER_TICK = 600; // not-policy: a batch bound
/** A resolved ✋ keeps the blocked seat as the hold owner this long (the LEADER-HAND-CONTRACT hold · mail-queue uses 30 min too). */
export const OWN_HAND_HOLD_MS = 30 * 60_000; // not-policy: the mail-queue resolveHand default
/** The bus digest that rides a voice turn is bounded (the tab's own-space block is 2,400). */
export const OWN_BUS_MAX_CHARS = 1_200; // not-policy: a display bound

const up = (s: string): string => s.trim().toUpperCase();
const oneLine = (s: string, n = 240): string => { const l = s.replace(/\s+/gu, ' ').trim(); return l.length <= n ? l : `${l.slice(0, n - 1)}…`; };

// ── ③ ✋ first response ─────────────────────────────────────────────────────────────────────────────────────────────────

export interface OwnHandsReport { open: number; resolved: number[]; escalated: number[]; failed: number[] }
export interface OwnHandsDeps {
  readonly address: string;
  readonly store: MsgStore;
  readonly now: Date;
  readonly ladder: HandLadderDeps;
  voice(msg: VoiceMessage): Promise<OwnInboxVoice>;
  readonly max?: number;
  readonly phases?: PhaseClock;
}

/** Each open ✋ whose receiver is `address` gets ONE outcome in this tick (≤ max). Never throws. */
export async function answerOwnHands(d: OwnHandsDeps): Promise<OwnHandsReport> {
  const out: OwnHandsReport = { open: 0, resolved: [], escalated: [], failed: [] };
  const hr = require('../msg/hand-raise-ladder.js') as typeof import('../msg/hand-raise-ladder.js');
  let hands: ReturnType<typeof hr.openHands> = [];
  try { hands = hr.openHands(d.store, { now: d.now.getTime(), involving: d.address })
    // a COS-door row (refs door-tier:) is the body's batch queue, not a ✋ the door answers on its own (COS 문 ② · 15-min card)
    .filter(h => up(h.receiver) === up(d.address) && !(h.refs ?? []).some(r => r.startsWith('door-tier:'))); } catch { return out; }
  out.open = hands.length;
  for (const h of hands.slice(0, d.max ?? OWN_HANDS_MAX_PER_TICK)) {
    if (!tickHasTime()) break;
    let v: OwnInboxVoice | null = null;
    try {
      const turn = () => tickRead(Infinity, () => d.voice({ id: h.id, from: h.blockedSeat, body: `[✋ ${h.reason}] ${h.body}`, at: new Date(h.createdAtMs).toISOString(), channel: 'hand', thread: `hand:${h.blockedSeat}` }));
      v = await (d.phases ? d.phases.time('inbox.voice', turn) : turn());
    } catch (e) { if (e instanceof TickBudgetExpired || !tickHasTime()) break; }
    if (!tickHasTime()) break;
    const judged = v ? oneLine(v.reply.replace(/\n— 근거: [^\n]*$/u, ''), 400) : '';
    const resolve = !!v && !v.folded && !v.escalated && !!judged;
    const head = `[${d.address} · 1차 응답]`;
    try {
      if (resolve) {
        hr.applyHandOutcome(d.store, { msgId: h.id, action: 'resolve', actor: h.receiver, owner: h.blockedSeat, deadline: new Date(d.now.getTime() + OWN_HAND_HOLD_MS).toISOString(),
          text: loopVoiceLine(`${head} ${judged}`, [`msg:${h.id}`]), via: 'loop-own-inbox' }, d.ladder);
        out.resolved.push(h.id);
      } else {
        const why = judged || (v ? '루프 권한 밖' : '목소리 실패');
        hr.applyHandOutcome(d.store, { msgId: h.id, action: 'escalate', actor: h.receiver,
          text: loopVoiceLine(`${head} 판단: ${why} · 추천: 위 칸이 결정 — 막힌 자리 ${h.blockedSeat} · 사유 ${h.reason}`, [`msg:${h.id}`]), via: 'loop-own-inbox' }, d.ladder);
        out.escalated.push(h.id);
      }
      // a tab that gave the outcome has read the ✋ — the same receipts (delivered → seen = ack) for the loop
      try {
        d.store.recordReceipt({ messageId: h.id, recipient: up(d.address), state: 'delivered', source: 'loop-agent' });
        recordInboxSeen(d.store, h.id, up(d.address));
      } catch { /* receipt is context */ }
    } catch { out.failed.push(h.id); /* stays open — the ladder's timer still moves it */ }
  }
  return out;
}

// ── ④ backlog fold ───────────────────────────────────────────────────────────────────────────────────────────────────────

export interface FoldReport { readonly run: string; scanned: number; info: number; answered: number; questions: number; notes: number[]; seen: number; /** ✋ rows already closed on the ladder (an open ✋ stays the ladder's) */ handsClosed: number; deferred?: boolean; cursor?: number }
export interface FoldDeps {
  readonly address: string;
  /** Old addresses of the same agent (agent.yaml identity.voices) — their unread rows are this agent's backlog too. */
  readonly aliases?: readonly string[];
  readonly store: MsgStore;
  readonly now: Date;
  /** The undo ledger (one JSON line per run) — absent = no undo line (tests). */
  readonly undoFile?: string;
  readonly cursorFile?: string;
  /** The command that reverses a run (shown in the note · the bus status). */
  readonly undoCommand?: (run: string) => string;
  readonly max?: number;
  /** GUARDIAN-MAIL-NO-REPLY (r1 must 1): per-mail «못 함» replies left in this pass (the disposition step spent the rest). */
  readonly unableMax?: number;
}

/** What a tick would fold — pure read (`eln loop agent <id> inbox` shows it). */
export function backlogRows(store: MsgStore, addresses: readonly string[], nowMs: number, max = OWN_FOLD_MAX_PER_TICK, afterId = 0, page?: InboxIdPage): Array<{ id: number; recipient: string; sender: string; question: boolean; answered: boolean; hand: boolean }> {
  if (!addresses.length) return [];
  const marks = addresses.map(() => '?').join(',');
  return store.db.query(`SELECT m.id, m.recipient, m.sender,
      CASE WHEN (m.intent IN ('request','decision') OR m.kind IN ('request','question','decision')) THEN 1 ELSE 0 END AS question,
      CASE WHEN EXISTS (SELECT 1 FROM msg_messages r WHERE r.reply_to = m.id AND r.sender IN (${marks})) THEN 1 ELSE 0 END AS answered,
      CASE WHEN m.refs_json LIKE '%"block:%' THEN 1 ELSE 0 END AS hand
    FROM ${page ? inboxPageFrom : 'msg_messages m'} WHERE m.recipient IN (${marks}) AND m.sender NOT IN (${marks}) AND m.id > ?
      AND ${INBOX_KIND_ALLOWED}
      -- past the door's window, or already answered by the agent (its body replied — a tab that answered has read it)
      AND (m.created_at < ? OR EXISTS (SELECT 1 FROM msg_messages r2 WHERE r2.reply_to = m.id AND r2.sender IN (${marks})))
      AND (m.refs_json IS NULL OR m.refs_json NOT LIKE '%"door-tier:%')
      AND NOT EXISTS (SELECT 1 FROM msg_receipts retry WHERE retry.message_id = m.id AND retry.recipient = m.recipient AND retry.reason = 'request-cells:retry')
      AND NOT EXISTS (SELECT 1 FROM msg_message_acks k WHERE k.message_id = m.id AND k.recipient = m.recipient)
    ORDER BY m.id ASC LIMIT ?`)
    .all(...addresses, ...(page ? [JSON.stringify(page.ids)] : []), ...addresses, ...addresses, afterId, retainedKinds(addresses), new Date(nowMs - OWN_INBOX_LOOKBACK_MS).toISOString(), ...addresses, max)
    .map(r => { const x = r as { id: number; recipient: string; sender: string; question: number; answered: number; hand: number }; return { id: x.id, recipient: x.recipient, sender: x.sender, question: x.question === 1, answered: x.answered === 1, hand: x.hand === 1 }; });
}

/** Fold the rows the 6 h window left behind ⊕ rows the agent already answered (an open ✋ and COS-door rows excluded — their owners
 *  keep them). Never throws. */
export function foldOwnBacklog(d: FoldDeps): FoldReport {
  const run = `${d.now.toISOString().replace(/[-:]/gu, '').slice(0, 13)}-${up(d.address).toLowerCase()}`;
  const out: FoldReport = { run, scanned: 0, info: 0, answered: 0, questions: 0, notes: [], seen: 0, handsClosed: 0 };
  const addresses = replyAddresses(d.address, d.aliases);
  if (!tickHasTime()) return { ...out, deferred: true };
  let cursor = readInboxCursor(d.cursorFile) ?? 0;
  let rows: ReturnType<typeof backlogRows> = [];
  const max = d.max ?? OWN_FOLD_MAX_PER_TICK;
  let page: InboxIdPage | undefined;
  try {
    const scanRows = Number.isFinite(tickTimeoutMs(Infinity)) ? readInboxDispositionPolicy().tickScanRows : undefined;
    const read = () => {
      page = scanRows ? inboxIdPage(d.store, addresses, scanRows, 'newer', cursor) : undefined;
      return tickHasTime() ? backlogRows(d.store, addresses, d.now.getTime(), max + 1, cursor, page) : [];
    };
    rows = read();
    if (cursor && !rows.length && !page?.ids.length && tickHasTime()) {
      cursor = 0;
      rows = read();
    }
    if (!tickHasTime()) return { ...out, deferred: true };
  } catch { return out; }
  if (rows.length > max) { out.deferred = true; rows.pop(); }
  out.scanned = rows.length;
  const reason = `backlog-fold:${run}`;
  const seen = (id: number, recipient: string): boolean => {
    try {
      d.store.recordReceipt({ messageId: id, recipient, state: 'delivered', source: 'loop-agent', reason });
      return recordInboxSeen(d.store, id, recipient, { reason, now: d.now });
    } catch { return false; }
  };
  const bySender = new Map<string, number[]>();
  // GUARDIAN-MAIL-NO-REPLY: a reply-duty request past the window gets its OWN «못 함 + 이유» reply (reply_to — the sender's 미회신
  // watcher reads reply rows), never only the bundled note
  const duty: Array<{ id: number; recipient: string; mail: Message }> = [];
  let dutyPolicy: ReturnType<typeof readInboxDispositionPolicy> | null = null;
  try { dutyPolicy = readInboxDispositionPolicy(); } catch { dutyPolicy = null; }
  const hr = require('../msg/hand-raise-ladder.js') as typeof import('../msg/hand-raise-ladder.js');
  for (const r of rows) {
    if (!tickHasTime()) { out.deferred = true; break; }
    const rawMsg = d.store.getMessage(r.id);
    if (!tickHasTime()) { out.deferred = true; break; }
    cursor = r.id;
    if (rawMsg && !r.answered && isDurableInboxRetry(d.store, rawMsg)) continue;
    if (rawMsg && isCrownProtectedInboxMail(rawMsg)) {
      // GUARDIAN-MAIL-NO-REPLY: a 대표 quote (no crown field) past the window folds like any mail — info = seen · a reply-duty ask =
      // «못 함»; real crown and a non-duty question stay
      const quoteOnly = !isCrownOriginInboxMail(rawMsg);
      const dutyQ = r.question && !r.answered && !!dutyPolicy && isReplyDutyRequest(rawMsg, dutyPolicy);
      if (!r.answered && (!quoteOnly || (r.question && !dutyQ))) continue;
    }
    if (r.hand) {
      // a ✋ is the ladder's until it is closed; a closed one (resolved · rejected · escalated · replied) is history — seen
      let closed = false;
      try { const h = hr.readHandMail(d.store, r.id); closed = !h || hr.handClosedOn(d.store, h) !== null; } catch { closed = false; }
      if (!closed) continue;
      out.handsClosed += 1;
      if (seen(r.id, r.recipient)) out.seen += 1;
      continue;
    }
    if (r.answered) out.answered += 1;
    else if (r.question) {
      out.questions += 1;
      if (rawMsg && dutyPolicy && isReplyDutyRequest(rawMsg, dutyPolicy)) {
        // bounded like the disposition run (reply_duty_unable_per_run) — the rest stay unread for the next tick
        if (duty.length < Math.min(dutyPolicy.replyDutyUnablePerRun, d.unableMax ?? dutyPolicy.replyDutyUnablePerRun)) duty.push({ id: r.id, recipient: r.recipient, mail: rawMsg });
        continue;
      }
      bySender.set(r.sender, [...(bySender.get(r.sender) ?? []), r.id]);
      continue;
    }
    else out.info += 1;
    if (seen(r.id, r.recipient)) out.seen += 1;
  }
  if (!out.deferred && page?.more) {
    cursor = page.ids.at(-1) ?? cursor;
    out.deferred = true;
  }
  for (const x of duty) {
    if (!tickHasTime()) { out.deferred = true; break; }
    try {
      const id = d.store.post({ from: up(d.address), to: x.mail.from, kind: 'reply', replyTo: x.id, refs: [`msg:${x.id}`, `own-inbox-fold:${run}`],
        body: viaAlias(d.address, x.mail, d.aliases) + replyDutyUnableLine(d.address, x.mail, d.now.getTime()) }, { dedupe: false }).id;
      if (typeof id === 'number') out.notes.push(id);
    } catch { continue; /* the request stays unread — the next tick replies once */ }
    if (seen(x.id, x.recipient)) out.seen += 1;
  }
  const undo = d.undoCommand?.(run) ?? '';
  for (const [sender, ids] of bySender) {
    if (!tickHasTime()) { out.deferred = true; break; }
    const hours = Math.round(OWN_INBOX_LOOKBACK_MS / 3_600_000);
    try {
      const note = d.store.post({ from: up(d.address), to: sender, kind: 'info', intent: 'info', refs: [...ids.slice(0, 10).map(id => `msg:${id}`), `own-inbox-fold:${run}`],
        body: loopVoiceLine(`[${up(d.address)} · 우편함 정리] 답하지 못한 질문 ${ids.length}통(${ids.slice(0, 8).map(id => `#${id}`).join(' ')}${ids.length > 8 ? ' …' : ''})은 ${hours}시간 창을 넘겨 닫습니다 — 아직 필요하면 새로 보내 주세요(다음 틱에 답합니다)${undo ? ` · 되돌리기 ${undo}` : ''}`) }, { dedupe: false }).id;
      out.notes.push(note);
      const rec = rows.find(r => r.id === ids[0])?.recipient ?? up(d.address);
      for (const id of ids) {
        if (!tickHasTime()) { out.deferred = true; break; }
        if (seen(id, rows.find(r => r.id === id)?.recipient ?? rec)) out.seen += 1;
      }
    } catch { /* the question stays unread — the next tick tries again */ }
  }
  // Receipts are authoritative. A wrapped scan revisits any unread row that was
  // protected, failed, or lost its time before its grouped note was committed.
  if (d.cursorFile) {
    out.cursor = out.deferred ? cursor : 0;
    writeInboxCursor(d.cursorFile, out.cursor);
  }
  if (d.undoFile && out.seen) {
    try { mkdirSync(dirname(d.undoFile), { recursive: true }); appendFileSync(d.undoFile, `${JSON.stringify({ run, at: d.now.toISOString(), address: up(d.address), reason, seen: out.seen, info: out.info, answered: out.answered, questions: out.questions, notes: out.notes })}\n`); }
    catch { /* the receipts carry the reason — undo still finds them */ }
  }
  return out;
}

/** Reverse one fold run: delete exactly the receipt rows it wrote (source loop-agent · reason backlog-fold:<run>) and the ack rows
 *  those `seen` rows created, where no other source saw the mail. The bundled notes stay (sent mail is a fact). */
export function undoBacklogFold(store: MsgStore, run: string): { receipts: number; acks: number; notes: number[] } {
  const reason = `backlog-fold:${run}`;
  const rows = store.db.query(`SELECT DISTINCT message_id AS id, recipient FROM msg_receipts WHERE source = 'loop-agent' AND reason = ?`).all(reason) as Array<{ id: number; recipient: string }>;
  let acks = 0;
  for (const r of rows) {
    const other = store.db.query(`SELECT 1 FROM msg_receipts WHERE message_id = ? AND recipient = ? AND state IN ('seen','accepted','rejected','done') AND NOT (source = 'loop-agent' AND (reason = ? OR reason LIKE ?)) LIMIT 1`).get(r.id, r.recipient, reason, `${reason}:%`);
    if (!other) acks += store.db.query(`DELETE FROM msg_message_acks WHERE message_id = ? AND recipient = ? AND status = 'acked'`).run(r.id, r.recipient).changes;
  }
  const receipts = store.db.query(`DELETE FROM msg_receipts WHERE source = 'loop-agent' AND (reason = ? OR reason LIKE ?)`).run(reason, `${reason}:%`).changes;
  const notes = (store.db.query(`SELECT id FROM msg_messages WHERE refs_json LIKE ?`).all(`%"own-inbox-fold:${run}"%`) as Array<{ id: number }>).map(r => r.id);
  return { receipts, acks, notes };
}

/** The fold runs recorded in an undo ledger (newest last). */
export function foldRuns(undoFile: string): Array<{ run: string; at: string; seen: number }> {
  if (!existsSync(undoFile)) return [];
  return readFileSync(undoFile, 'utf8').split('\n').filter(Boolean).flatMap(l => { try { const j = JSON.parse(l) as { run: string; at: string; seen: number }; return [{ run: j.run, at: j.at, seen: j.seen }]; } catch { return []; } });
}

// ── ① ⑤ the bus, read like a tab ─────────────────────────────────────────────────────────────────────────────────────────

/** The spaces a loop agent reads: its member space (agent.yaml `space:` or its L0's) ⊕ HQ — items addressed to it (a loop is not a
 *  space leader: it never sees raw CEO words). Pure. */
export function ownBusSpaces(space: string): SeatBusSpace[] {
  return [...new Set([up(space), 'HQ'])].map(s => ({ space: s, view: 'addressed' as const }));
}

export type OwnBusRead = import('../op-context-bus/seat-turn.js').SeatSpacesDigest;

// ── ELAN-CONTEXT-RECEPTOR (대표 12-19 07:0x «엘란으로 바뀐 뒤 맥락 전파 · 수신 가능한 구조인가») ────────────────────────────────
// S: a tab's turn carried its bus digest every turn. A loop's pass read the same digest but let it ride ONLY the mail voice turns
//    (answerOwnInbox context) — a tick with no thinking mail turn acked the digest unseen (12-19 06:4x probe: TRAIN-MANAGER's two
//    mails took the «묶음» lane · HQ acked · no brain saw it), and a tick with mail echoed it into every reply (DSP: 5 senders).
// C: no new door · the bus stays the context door (mail = asks with ack/deadline) · one bounded turn, only when something is
//    addressed to the agent and no mail turn already carried it.
// Q: how does context an OP/coordinator addresses to a loop reach its brain, and how does the sender know it landed?
// A: `receiveContext` — addressed digest ⊕ no mail turn carried it → ONE voice turn on channel `bus` (immediate lane) asking
//    «반영/해당 없음/막힘 + 다음 행동» → one bus `status` in the L0 space (key receptor:<addr>:<last id> · refs bus:<id>) → ack.
//    INVARIANT: the status refs = the items a thinking voice received = what the cursor passes; each space acks only up to its first
//    undelivered addressed item (out of time · past the 12-line turn bound · status unwritten · space unreadable → the next tick).
//    A folded voice (off · shadow · no LLM) acks what it was handed with `via: folded` so a voiceless agent never loops.
// 세 얼굴: 관측 = tick JSON `inbox.receptor` ⊕ the bus status line (OP space full view) / 판단 근거 = the addressed digest only
//   (owner · seat:<SEAT> ref · decision/commitment/handoff) / 수복과 인계 = held cursor → next tick · folded → the status says so.

/** The receptor's question (one line · the digest follows). */
export const RECEPTOR_ASK = '[맥락 수용체] 버스에서 너에게 온 맥락이다(우편 아님 · 답장은 가지 않는다). 항목마다 한 줄: 반영함 / 해당 없음 / 막힘 — 이유와 네 다음 틱 행동. 실행이 필요하면 네 문(act)으로.';
/** The bus types a seat's turn digests as «할 일» (seat-turn DIGESTED) — the ones a receptor answers. */
const RECEPTOR_TYPES: ReadonlySet<string> = new Set(['handoff', 'commitment', 'decision']);
/** Lines of the receptor turn's body (every item stays in the turn's refs and the status refs). */
const RECEPTOR_BODY_LINES = 12; // not-policy: a display bound

export interface ReceptorItem { readonly id: string; readonly type: string; readonly from: string; readonly body: string; readonly space: string }
/** The receptor's read of the bus: the addressed items (others' writes) ⊕ per space every fresh id up to the digest's ackTo ⊕ the
 *  spaces it could not re-read (their cursor holds). */
export interface ReceptorRead { readonly items: readonly ReceptorItem[]; readonly fresh: ReadonlyMap<string, readonly string[]>; readonly failed: readonly string[] }

/** Every addressed item this tick's digest would ack (per space: after the seat's cursor · up to the block's ackTo) that someone
 *  else wrote — not only the 5 the digest text shows. Its own commitments echo back in the addressed view and are left out. A space
 *  that cannot be re-read is `failed` (never «nothing addressed»). */
export function addressedUnseen(stateRoot: string, address: string, bus: OwnBusRead, aliases?: readonly string[]): ReceptorRead {
  const b = require('../op-context-bus/bus.js') as typeof import('../op-context-bus/bus.js');
  const { addressedTo } = require('../op-context-bus/seat-turn.js') as typeof import('../op-context-bus/seat-turn.js');
  const seats = [...new Set([up(address), ...(aliases ?? []).map(up)].filter(Boolean))];
  const items: ReceptorItem[] = []; const fresh = new Map<string, string[]>(); const failed: string[] = [];
  for (const blk of bus.blocks) {
    if (!blk.ackTo) continue;
    try {
      const acks = b.readAcks(stateRoot, blk.space);
      let cursor: string | null = null;
      for (const s of seats) {
        const c = b.ackCursor(acks, s);
        if (c !== null && (cursor === null || c > cursor)) cursor = c;
      }
      const since = b.busSince(b.readBus(stateRoot, blk.space), cursor).filter(i => i.id <= blk.ackTo!);
      fresh.set(blk.space, since.map(i => i.id));
      for (const i of since) {
        if (!RECEPTOR_TYPES.has(i.type) || seats.includes(up(i.from)) || !seats.some(s => addressedTo(i, s)) || items.some(o => o.id === i.id)) continue;
        items.push({ id: i.id, type: i.type, from: i.from, body: i.body, space: blk.space });
      }
    } catch { failed.push(blk.space); }
  }
  return { items, fresh, failed };
}

export interface ReceptorReport {
  /** none = nothing addressed · mail = a thinking mail turn carried every item · turn = the receptor's own turn (⊕ mail) · folded =
   *  voiceless (off · shadow · no LLM · batched) · unconfirmed = the voice named no model · held = nothing received this tick. */
  readonly via: 'none' | 'mail' | 'turn' | 'folded' | 'unconfirmed' | 'held';
  readonly items: readonly string[];
  /** INVARIANT: the items a thinking voice actually received this tick = the status refs = what the cursor may pass (folded /
   *  unconfirmed: every item handed to the voiceless voice · held: none). */
  readonly delivered: readonly string[];
  readonly status?: string | null;
  /** why something was not delivered (time · answer-only · voice-error · status-unwritten · over-turn-bound). */
  readonly why?: string;
}

/** One receptor step. Never throws. The pass acks each space only up to the first addressed item NOT in `delivered`. */
export async function receiveContext(d: Pick<OwnInboxPassDeps, 'address' | 'l0' | 'now' | 'voice' | 'bus' | 'answerOnly' | 'receptor'>, bus: OwnBusRead, all: readonly ReceptorItem[], inbox: OwnInboxReport): Promise<ReceptorReport> {
  const ids = all.map(i => i.id);
  if (!all.length || d.receptor === false) return { via: 'none', items: ids, delivered: ids };
  // a thinking mail turn saw exactly the items its digest text shows (5 per space) — the rest still need a turn
  const visible = inbox.contextRode ? mailDigestItemIds(bus.text) : undefined;
  const byMail = all.filter(i => visible?.has(i.id));
  const rest = all.filter(i => !visible?.has(i.id));
  const hold = (why: string): ReceptorReport => ({ via: 'held', items: ids, delivered: [], why });
  const writeStatus = (got: readonly ReceptorItem[], model: string, line: string): string | null => {
    try {
      return d.bus!({ type: 'status', from: d.address, key: `receptor:${d.address}:${got[got.length - 1]!.id}`, refs: got.map(i => `bus:${i.id}`),
        body: `${d.address} 맥락 수용 ${got.length}건(${model}): ${oneLine(line, 300)}` }, d.l0);
    } catch { return null; }
  };
  if (!d.bus) return hold('status-unwritten');
  if (!rest.length) {
    const status = writeStatus(byMail, 'mail', '우편 목소리 턴이 함께 읽음');
    return status ? { via: 'mail', items: ids, delivered: byMail.map(i => i.id), status } : hold('status-unwritten');
  }
  if (d.answerOnly) return hold('answer-only');
  if (inbox.deferred || !tickHasTime()) return hold('time');
  const turn = rest.slice(0, RECEPTOR_BODY_LINES);   // the rest past the bound waits for the next tick (cursor stops before it)
  let v: OwnInboxVoice;
  try {
    v = await tickRead(Infinity, () => d.voice({ id: `bus:${turn[turn.length - 1]!.id}`, from: 'BUS', channel: 'bus', thread: 'bus:receptor', at: d.now.toISOString(),
      body: `${RECEPTOR_ASK}\n\n${turn.map(i => `- ${i.id} ${i.type} ${i.from}: ${oneLine(i.body, 240)}`).join('\n')}`, kind: 'handoff', refs: turn.map(i => `bus:${i.id}`) }));
  } catch { return hold('voice-error'); }
  const handed = [...byMail, ...turn].map(i => i.id);
  const over = rest.length > turn.length ? { why: 'over-turn-bound' } : {};
  if (v.folded || v.withheld || v.model === null) return { via: 'folded', items: ids, delivered: handed, ...over };
  if (!voiceThought(v)) return { via: 'unconfirmed', items: ids, delivered: handed, ...over };
  const got = [...byMail, ...turn];
  const status = writeStatus(got, String(v.model), v.reply);
  if (!status) return hold('status-unwritten');
  return { via: 'turn', items: ids, delivered: handed, status, ...over };
}

/** Pure: how far each space's cursor may move — the digest's ackTo, cut before the first addressed item not delivered; a space
 *  the receptor could not re-read does not move. */
export function receptorAckTo(bus: OwnBusRead, read: ReceptorRead, delivered: readonly string[]): Array<{ space: string; ackTo: string | null }> {
  const got = new Set(delivered);
  return bus.blocks.map(blk => {
    if (!blk.ackTo) return { space: blk.space, ackTo: null };
    if (read.failed.includes(blk.space)) return { space: blk.space, ackTo: null };
    const missing = read.items.filter(i => i.space === blk.space && !got.has(i.id)).map(i => i.id).sort()[0];
    if (!missing) return { space: blk.space, ackTo: blk.ackTo };
    const before = (read.fresh.get(blk.space) ?? []).filter(id => id < missing);
    return { space: blk.space, ackTo: before.length ? before[before.length - 1]! : null };
  });
}

// ── the pass ─────────────────────────────────────────────────────────────────────────────────────────────────────────────

export interface OwnInboxPassReport extends OwnInboxReport {
  hands: OwnHandsReport;
  fold: FoldReport;
  disposition?: DisposeInboxReport;
  busRead: number;
  busAcked: string[];
  receptor?: ReceptorReport;
}
export interface OwnInboxPassDeps extends Omit<OwnInboxDeps, 'context'> {
  readonly stateRoot: string;
  /** The member space (bus reads) — absent = the L0 seat's space. */
  readonly space?: string;
  /** The ✋ ladder (absent = no ✋ step · tests of the mail step alone). */
  readonly ladder?: HandLadderDeps;
  readonly undoFile?: string;
  readonly undoCommand?: (run: string) => string;
  /** COS-INBOX-BACKLOG: JSONL disposition ledger path (written when backlog disposition runs). */
  readonly disposeLedgerFile?: string;
  /** COS-INBOX-BACKLOG: 'auto' (default: runs when unread > policy.unreadCap), 'always', or 'off'. */
  readonly disposeMode?: 'auto' | 'always' | 'off';
  /** off / shadow level: answer only (the voice folds) — no ✋ outcome (no ladder passed) and no fold. */
  readonly noFold?: boolean;
  readonly foldMax?: number;
  readonly foldCursorFile?: string;
  readonly answerOnly?: boolean;
  /** ELAN-CONTEXT-RECEPTOR switch — false = the digest rides mail turns only (the pre-receptor pass · sims prove the RED). */
  readonly receptor?: boolean;
  /** The receptor's bus re-read (default addressedUnseen) — the bus boundary, swappable in sims (an unreadable space). */
  readonly receptorRead?: (stateRoot: string, address: string, bus: OwnBusRead, aliases?: readonly string[]) => ReceptorRead;
}

/** One pass of everything above, in order. Never throws (each step fail-soft). */
export async function runOwnInboxPass(d: OwnInboxPassDeps): Promise<OwnInboxPassReport> {
  const st = require('../op-context-bus/seat-turn.js') as typeof import('../op-context-bus/seat-turn.js');
  const timed = <T>(name: string, fn: () => T): T => d.phases ? d.phases.time(name, fn) : fn();
  let bus: OwnBusRead = { text: null, blocks: [] };
  try { if (tickHasTime()) bus = timed('inbox.bus-read', () => st.seatBusDigests(d.stateRoot, { seat: d.address, ...(d.aliases ? { aliases: d.aliases } : {}), now: d.now.getTime(), spaces: ownBusSpaces(d.space ?? d.l0), maxChars: OWN_BUS_MAX_CHARS })); } catch { /* fail-open */ }
  let disposition: DisposeInboxReport | undefined;
  const disposeMode = d.noFold || d.answerOnly ? 'off' : (d.disposeMode ?? 'auto');
  if (disposeMode !== 'off' && tickHasTime()) {
    try {
      const addresses = replyAddresses(d.address, d.aliases);
      const policy = readInboxDispositionPolicy();
      const bounded = Number.isFinite(tickTimeoutMs(Infinity));
      const cursorFile = d.disposeLedgerFile ? `${d.disposeLedgerFile}.cursor` : undefined;
      disposition = timed('inbox.disposition', () => {
        const run = () => {
          const cursor = bounded ? readInboxCursor(cursorFile) : undefined;
          const sample = bounded ? inboxIdPage(d.store, addresses, policy.tickScanRows, 'older') : undefined;
          if (!tickHasTime()) return { ok: false, deferred: true, ledgerWritten: false };
          const beforeUnread = unackedInboxCount(d.store, addresses, sample);
          if (!tickHasTime()) return { ok: false, deferred: true, ledgerWritten: false };
          if (disposeMode !== 'always' && beforeUnread <= policy.unreadCap && !(cursor && sample?.more)) return undefined;
          let tickPage = cursor ? inboxIdPage(d.store, addresses, policy.tickScanRows, 'older', cursor) : sample;
          if (cursor && !tickPage?.ids.length && tickHasTime()) tickPage = sample;
          return disposeInboxBacklog({ ...d, policy, beforeUnread: tickPage === sample ? beforeUnread : undefined, tickPage, cursorFile, ledgerFile: d.disposeLedgerFile });
        };
        return bounded ? withTickSlice(policy.tickDisposeSec * 1000, run) : run();
      });
      if (disposition) {
        const ent = disposition.entry;
        if (tickHasTime() && disposition.ok && ent && ent.disposed.total > 0 && d.bus) {
          try {
            d.bus({
              type: 'status',
              from: d.address,
              key: `own-inbox-dispose:${d.address}:${ent.run}`,
              refs: [`dispose:${ent.run}`],
              body: `${d.address} 우편함 백로그 처분: 미읽음 ${ent.sampledUnread ? '표본 ' : ''}${ent.beforeUnread}→${ent.afterUnread}(상한 ${ent.unreadCap}) · 정보성 ${ent.disposed.infoAuto} · 목소리접힘 ${ent.disposed.voiceFolded} · 만료 ${ent.disposed.expired} · 같은꼴접기 ${ent.disposed.foldedDuplicates} · 상한초과 ${ent.disposed.capOverflow} · 남김 요청 ${ent.kept.requests}${ent.undoCommand ? ` · 되돌리기 ${ent.undoCommand}` : ''}`,
            }, d.l0);
          } catch { /* context only */ }
        }
      }
    } catch { /* fail-soft */ }
  }
  const busAckFn = d.busAck ?? (d.bus ? (id: string, actor: string, space: string) => {
    const { busAck: ack } = require('../op-context-bus/bus.js') as typeof import('../op-context-bus/bus.js');
    ack(d.stateRoot, id, actor, { space });
    return true;
  } : undefined);
  const inbox = await timed('inbox.answer', () => answerOwnInbox({ ...d, ...(busAckFn ? { busAck: busAckFn } : {}), context: bus.text }));
  const hands = !d.answerOnly && d.ladder && tickHasTime() ? await timed('inbox.hands', () => answerOwnHands({ address: d.address, store: d.store, now: d.now, ladder: d.ladder!, voice: d.voice, phases: d.phases })) : { open: 0, resolved: [], escalated: [], failed: [] };
  const fold = d.noFold || d.answerOnly ? { run: '', scanned: 0, info: 0, answered: 0, questions: 0, notes: [], seen: 0, handsClosed: 0 } : timed('inbox.fold', () => foldOwnBacklog({ max: d.foldMax, cursorFile: d.foldCursorFile, address: d.address, ...(d.aliases ? { aliases: d.aliases } : {}), store: d.store, now: d.now,
    ...(d.undoFile ? { undoFile: d.undoFile } : {}), ...(d.undoCommand ? { undoCommand: d.undoCommand } : {}),
    // r1 must 1: ONE per-mail «못 함» budget per pass — the fold spends what the disposition left
    ...(disposition?.unableReplies ? { unableMax: Math.max(0, (() => { try { return readInboxDispositionPolicy().replyDutyUnablePerRun; } catch { return 0; } })() - disposition.unableReplies) } : {}) }));
  if (tickHasTime() && fold.seen && d.bus) {
    try {
      d.bus({ type: 'status', from: d.address, key: `own-inbox-fold:${d.address}:${fold.run}`, refs: fold.notes.slice(0, 6).map(id => `msg:${id}`),
        body: `${d.address} 우편함 정리: 오래된 정보성 ${fold.info}통 · 이미 답한 ${fold.answered}통 · 닫힌 ✋ ${fold.handsClosed}통 접음 · 창 밖 질문 ${fold.questions}통(보낸 이에게 한 통씩 ${fold.notes.length}통)${d.undoCommand ? ` · 되돌리기 ${d.undoCommand(fold.run)}` : ''}` }, d.l0);
    } catch { /* context only */ }
  }
  const read: ReceptorRead = d.receptor === false ? { items: [], fresh: new Map(), failed: [] } : (d.receptorRead ?? addressedUnseen)(d.stateRoot, d.address, bus, d.aliases);
  const receptor = await timed('inbox.receptor', () => receiveContext(d, bus, read.items, inbox));
  let busAcked: string[] = [];
  try {
    if (tickHasTime()) {
      const seats = [...new Set([up(d.address), ...(d.aliases ?? []).map(up)].filter(Boolean))];
      busAcked = receptorAckTo(bus, read, receptor.delivered)
        .filter(a => {
          if (!st.ackSeatDigest(d.stateRoot, d.address, a.ackTo, a.space)) return false;
          for (const s of seats) if (s !== up(d.address)) st.ackSeatDigest(d.stateRoot, s, a.ackTo, a.space);
          return true;
        })
        .map(a => a.space);
    }
  } catch { busAcked = []; }
  const busRead = bus.blocks.filter(b => b.ackTo).length;
  return { ...inbox, hands, fold, ...(disposition ? { disposition } : {}), busRead, busAcked, ...(receptor.via !== 'none' ? { receptor } : {}) };
}

/** The pending work a pass would do — cheap reads only (a pulse decides whether to build its voice). */
export function ownInboxDue(store: MsgStore, address: string, nowMs: number): boolean {
  const { pendingOwnMail } = require('./own-inbox.js') as typeof import('./own-inbox.js');
  if (pendingOwnMail(store, address, nowMs, 1).length) return true;
  try {
    const hr = require('../msg/hand-raise-ladder.js') as typeof import('../msg/hand-raise-ladder.js');
    return hr.openHands(store, { now: nowMs, involving: address }).some(h => up(h.receiver) === up(address));
  } catch { return false; }
}

/** The agent as the pass needs it — from graphs/loop-agents/<id>/agent.yaml (THE declaration: address · voices · L0 · space). */
export function ownInboxAgent(id: string, fallback: { address: string; l0: string }): { address: string; aliases: string[]; l0: string; space: string } {
  try {
    const { resolve } = require('node:path') as typeof import('node:path');
    const { cardsRoot } = require('./card.js') as typeof import('./card.js');
    const own = require('../kit/supervisor-index/owners.js') as typeof import('../kit/supervisor-index/owners.js');
    const { loadOrgMap, DEFAULT_ORG } = require('../org/org-map.js') as typeof import('../org/org-map.js');
    // Every inbox tick reads the whole roster. Keep the standard parser for YAML Bun cannot parse.
    const agents = own.readAgents(resolve(cardsRoot(), '..', '..'), text => {
      try { return Bun.YAML.parse(text); }
      catch { return (require('yaml') as typeof import('yaml')).parse(text); }
    });
    const k = agents.findIndex(a => a.id === id);
    if (k < 0) return { address: fallback.address, aliases: [], l0: fallback.l0, space: fallback.l0 };
    let org = DEFAULT_ORG; try { org = loadOrgMap().org; } catch { org = DEFAULT_ORG; }
    const m = own.loopMembership([agents[k]!], org, agents)[0]!;
    // a duty that names the agent itself (DEFAULT_ORG resource-supervision → GUARDIAN · release-supervision → RELEASE-ROCKET) is not
    // an L0 — the runtime's own supervisor (the caller's fallback) is
    const l0 = m.l0 && m.l0 !== m.address ? m.l0 : fallback.l0;
    // Mail writes resolve liaison aliases even when the installed roster keeps its old identity.
    // Read the current owner's box and retain historical names for rows stored before the rename.
    const address = canonicalSeatId(m.address);
    const aliases = [...new Set([...formerTitles(address), m.address, ...(agents[k]!.voices ?? [])])].filter(a => a !== address);
    return { address, aliases, l0, space: m.l0 === m.address && !agents[k]!.space ? fallback.l0 : m.space };
  } catch { return { address: fallback.address, aliases: [], l0: fallback.l0, space: fallback.l0 }; }
}

/** Live: the whole pass for agent `id` on the live ledgers (msg store · bus · ✋ ladder · undo ledger in its home). Never throws. */
/** RECIPE-REACH — the message a loop agent's voice turn reads carries the recipe line for the live signals ⊕ its own text (every
 *  loop agent's inbox voice — v2 card · judge-butler · guardian — passes here) · no hit = the message unchanged. */
export function recipeVoiceMessage(m: VoiceMessage, dir?: string): VoiceMessage {
  try {
    const line = (require('../kit/recipe-book/live.js') as typeof import('../kit/recipe-book/live.js')).liveRecipeReachLine({ text: m.body, ...(dir ? { dir } : {}) });
    return line ? { ...m, body: `${m.body}\n${line}` } : m;
  } catch { return m; }
}

export async function liveOwnInboxPass(id: string, o: { stateRoot: string; now: Date; voice: (m: VoiceMessage) => Promise<OwnInboxVoice>; fallback: { address: string; l0: string }; max?: number; foldMax?: number; dbBusyMs?: number; phases?: PhaseClock; answerAfterId?: boolean; answerOnly?: boolean; acts?: boolean; /** DSP-INBOX-DEAD-SINCE-1213 sim switch — the pre-fix pager and no fold cursor (scenes prove the RED). */ legacyPager?: boolean; requestCells?: false;
  /** Substitute the command transport while retaining policy matching and receipt delivery. */
  doorPorts?: import('../kit/mail-act-door/index.js').DoorPorts;
  /** The runtime's L0 (the card's supervisor) — wins over the membership's. */ l0?: string; openStore?: () => { store: MsgStore; close(): void } }): Promise<OwnInboxPassReport | null> {
  try {
    if (!tickHasTime()) return null;
    const a = ownInboxAgent(id, o.fallback);
    const { join } = require('node:path') as typeof import('node:path');
    const { agentHome } = require('./memory.js') as typeof import('./memory.js');
    const { openLiveStore } = require('./live.js') as typeof import('./live.js');
    const { busPost } = require('../op-context-bus/bus.js') as typeof import('../op-context-bus/bus.js');
    const hr = require('../msg/hand-raise-ladder.js') as typeof import('../msg/hand-raise-ladder.js');
    const opened = o.openStore?.();
    const store = opened?.store ?? (o.dbBusyMs === undefined ? openLiveStore() : (() => {
      const { MsgStore } = require('../msg/msg-store.js') as typeof import('../msg/msg-store.js');
      return new MsgStore(undefined, { busyTimeoutMs: tickTimeoutMs(o.dbBusyMs) });
    })());
    try {
      let ladder: HandLadderDeps | undefined;
      try { ladder = { ladder: hr.loadFederationLadder(), now: () => o.now.getTime(), raiseDecision: hr.spawnHandDecision }; } catch { ladder = undefined; }
      // GUARDIAN-CAPACITY-DOOR: the doors the agent declares (agent.yaml `doors:`) act on a ref-tagged mail before the voice
      const dk = require('../kit/mail-act-door/index.js') as typeof import('../kit/mail-act-door/index.js');
      const doors = o.acts === false ? [] : dk.agentDoors(id);
      const rejectionReply = (m: Message) => {
        // An unowned order can also name a valid lever. Never run it or let it hide the bad ref.
        for (const ref of m.refs ?? []) {
          const miss = dk.unmappedRef(doors, { refs: [ref] });
          if (miss) return { reply: miss.reply, refs: [`msg:${m.id}`, `door:${miss.door.id}:unmapped`] };
        }
        return null;
      };
      const argvDoor = doors.length ? async (m: Message) => {
        const rejectedLever = rejectionReply({ ...m, refs: (m.refs ?? []).filter(ref => ref.startsWith('lever:')) });
        if (rejectedLever) return rejectedLever;
        const match = dk.matchDoor(doors, { refs: m.refs ?? [] });
        if (!match) return rejectionReply(m);
        const ports = o.doorPorts ?? (require('../kit/mail-act-door/live.js') as typeof import('../kit/mail-act-door/live.js')).liveDoorPorts({ agent: id, address: a.address, stateRoot: o.stateRoot, store, msgId: m.id });
        if (!ports) return null;
        const r = await dk.runDoor(match, { id: m.id, from: m.from, body: m.body, refs: m.refs ?? [] }, ports);
        return { reply: r.reply, refs: r.refs };
      } : undefined;
      // PRESCRIPTION-TO-OWNER-KPI ③: a fan-out actor (prescription-mail.yaml fanout.actors · COS) spreads a multi-owner ask — one row in
      // each owner's box (from the original sender) ⊕ one reply listing them — before the argv doors and the voice
      const pm = require('../kit/mail-door/prescription-mail.js') as typeof import('../kit/mail-door/prescription-mail.js');
      const pmPolicy = o.acts === false ? null : pm.readPrescriptionMailPolicy();
      const fanout = pmPolicy?.fanout.actors.includes(a.address.toUpperCase()) ? (m: Message) => {
        const r = pm.fanoutDoor(store, a.address, { id: m.id, from: m.from, body: m.body, refs: m.refs ?? [], deadlineAt: m.deadlineAt ?? null }, pm.liveKnownAddresses(), pmPolicy, o.now);
        return r ? { reply: r.reply, refs: r.refs, ...(r.retry ? { retry: true } : {}) } : null;
      } : undefined;
      const supply = o.acts === false || o.requestCells === false ? null
        : (require('../kit/request-cells/index.js') as typeof import('../kit/request-cells/index.js'))
          .requestCellsDoor(a.address, o.stateRoot, o.now);
      const door = o.acts !== false ? async (m: Message) => {
        if (a.address === 'BRD' && m.refs?.includes('act:brd-breach-check')) {
          if (!['OP', 'COS', 'TC'].includes(m.from.toUpperCase())) return { reply: 'Refused: sender cannot order the BRD breach check.', refs: [] };
          const { liveSelfBreachTick } = require('../kit/elan-organ/self-breach-act.js') as typeof import('../kit/elan-organ/self-breach-act.js');
          const tick = liveSelfBreachTick(o.stateRoot, id, o.now);
          if (!tick.result || tick.result.incident) return { retry: true, reply: '', refs: [] };
          const r = tick.result;
          if (!r.flow || r.flow.value === null) return { reply: 'BRD breach check: flow KPI unmeasured; no lever pulled.', refs: [] };
          if (r.failed.length) return { reply: `BRD breach check: lever failed: ${r.failed.map(x => `${x.lever}: ${x.why}`).join('; ')}`, refs: [] };
          return { reply: `BRD breach check: ${r.breached ? 'breached' : 'not breached'}; ${r.pulled.length ? `pulled ${r.pulled.map(x => x.lever).join(', ')}` : 'no lever pulled'}.`, refs: [] };
        }
        if (a.address === 'RUN-DOCTOR' && m.refs?.includes('act:measured-cpu-space')) {
          if (m.from.toUpperCase() !== 'OP') return { reply: 'Refused: only OP may order measured CPU spacing.', refs: [] };
          try {
            const { actMeasuredCpu } = require('../kit/host-load-relief/measured-order.js') as typeof import('../kit/host-load-relief/measured-order.js');
            const result = actMeasuredCpu(o.stateRoot, o.now.getTime(), m.id);
            return result.ok ? { reply: result.line, refs: [] } : { retry: true, reply: '', refs: [] };
          } catch { return { retry: true, reply: '', refs: [] }; }
        }
        if (a.address === 'GUARDIAN' && m.refs?.includes('act:worktree-reclaim')) {
          if (!['OP', 'COS', 'TC', 'RUN-DOCTOR'].includes(m.from.toUpperCase())) return { reply: 'Refused: sender cannot order worktree-reclaim.', refs: [] };
          const retry = { retry: true, reply: '', refs: [] };
          try {
            const { runPolicyWorktreeReclaim } = require('../kit/res-organs/world-rows-live.js') as typeof import('../kit/res-organs/world-rows-live.js');
            const { run, blind } = runPolicyWorktreeReclaim(o.stateRoot, o.now, { apply: true });
            if (blind) return retry;
            return { reply: `worktree-reclaim: worktrees ${run.total} · judged ${run.judged} · removed ${run.removed.length} · kept ${Object.entries(run.kept).map(([k, v]) => `${k} ${v}`).join(' · ') || '-'}`, refs: [] };
          } catch { return retry; }
        }
        if (a.address === 'BRD' && m.refs?.some(ref => ref === 'needs-contract' || ref.startsWith('contract-undo:'))) {
          const intake = require('../kit/contract-intake/index.js') as typeof import('../kit/contract-intake/index.js');
          // An unreadable right or ledger leaves the prescription pending, never with the voice.
          const retry = { retry: true, reply: '', refs: [] };
          try { return intake.contractMail(id, a.address, o.stateRoot, o.now, m) ?? retry; }
          catch { return retry; }
        }
        const order = supply?.(m);
        if (order) return order;
        // A readable policy can rule this mail out, including for a non-actor.
        // Only then release a previous request-cells hold before other doors/voice.
        if (o.requestCells !== false) {
          store.db.query('DELETE FROM msg_inbox_durable_retries WHERE message_id = ? AND recipient = ?').run(m.id, m.to);
        }
        const spread = fanout ? fanout(m) : null;
        if (spread) return spread;
        return argvDoor ? await argvDoor(m) : null;
      } : undefined;
      return await runOwnInboxPass({ address: a.address, aliases: a.aliases, l0: o.l0 ?? a.l0, space: a.space, store, stateRoot: o.stateRoot, now: o.now, voice: (m) => o.voice(recipeVoiceMessage(m)), ...(door ? { door, rejectionReply } : {}),
        max: o.max, foldMax: o.foldMax, phases: o.phases, answerOnly: o.answerOnly,
        ...(o.answerAfterId ? { answerAfterId: true, answerCursorFile: join(agentHome(o.stateRoot, id), 'inbox-answer-after.cursor') }
          : o.answerOnly ? {} : { answerCursorFile: join(agentHome(o.stateRoot, id), 'inbox-answer.cursor') }),
        // DSP-INBOX-DEAD-SINCE-1213: the fold always keeps its cursor — without it every bounded tick re-read the OLDEST page of the
        // box (all acked) and folded nothing (DSP inbox-fold.jsonl last row 12-13 · 11-12 broadcasts unread)
        ...(o.legacyPager ? { answerHeadFirst: false } : { foldCursorFile: join(agentHome(o.stateRoot, id), 'inbox-fold.cursor') }), ...(ladder && o.acts !== false ? { ladder } : {}), ...(o.acts === false ? { noFold: true } : {}),
        bus: (item, space) => { const r = busPost(o.stateRoot, item, { space }); return r.kind === 'posted' ? r.entry.id : r.id; },
        undoFile: join(agentHome(o.stateRoot, id), 'inbox-fold.jsonl'),
        disposeLedgerFile: join(agentHome(o.stateRoot, id), 'backlog-disposition.jsonl'),
        undoCommand: (run) => `eln loop agent ${id} inbox undo ${run}` });
    } finally { if (opened) opened.close(); else store.close(); }
  } catch { return null; }
}

export type { Message };
