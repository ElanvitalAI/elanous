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
import type { HandLadderDeps } from '../msg/hand-raise-ladder.js';
import type { SeatBusSpace } from '../op-context-bus/spaces.js';
import {
  answerOwnInbox,
  disposeInboxBacklog,
  isCrownProtectedInboxMail,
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
      for (const state of ['delivered', 'seen'] as const) { try { d.store.recordReceipt({ messageId: h.id, recipient: up(d.address), state, source: 'loop-agent' }); } catch { /* receipt is context */ } }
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
      -- past the door's window, or already answered by the agent (its body replied — a tab that answered has read it)
      AND (m.created_at < ? OR EXISTS (SELECT 1 FROM msg_messages r2 WHERE r2.reply_to = m.id AND r2.sender IN (${marks})))
      AND (m.refs_json IS NULL OR m.refs_json NOT LIKE '%"door-tier:%')
      AND NOT EXISTS (SELECT 1 FROM msg_message_acks k WHERE k.message_id = m.id AND k.recipient = m.recipient)
    ORDER BY m.id ASC LIMIT ?`)
    .all(...addresses, ...(page ? [JSON.stringify(page.ids)] : []), ...addresses, ...addresses, afterId, new Date(nowMs - OWN_INBOX_LOOKBACK_MS).toISOString(), ...addresses, max)
    .map(r => { const x = r as { id: number; recipient: string; sender: string; question: number; answered: number; hand: number }; return { id: x.id, recipient: x.recipient, sender: x.sender, question: x.question === 1, answered: x.answered === 1, hand: x.hand === 1 }; });
}

/** Fold the rows the 6 h window left behind ⊕ rows the agent already answered (an open ✋ and COS-door rows excluded — their owners
 *  keep them). Never throws. */
export function foldOwnBacklog(d: FoldDeps): FoldReport {
  const run = `${d.now.toISOString().replace(/[-:]/gu, '').slice(0, 13)}-${up(d.address).toLowerCase()}`;
  const out: FoldReport = { run, scanned: 0, info: 0, answered: 0, questions: 0, notes: [], seen: 0, handsClosed: 0 };
  const addresses = [...new Set([d.address, ...(d.aliases ?? [])].map(up))];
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
      return d.store.recordReceipt({ messageId: id, recipient, state: 'seen', source: 'loop-agent', reason }).recorded;
    } catch { return false; }
  };
  const bySender = new Map<string, number[]>();
  const hr = require('../msg/hand-raise-ladder.js') as typeof import('../msg/hand-raise-ladder.js');
  for (const r of rows) {
    if (!tickHasTime()) { out.deferred = true; break; }
    const rawMsg = d.store.getMessage(r.id);
    if (!tickHasTime()) { out.deferred = true; break; }
    cursor = r.id;
    if (rawMsg && isCrownProtectedInboxMail(rawMsg)) continue;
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
    else if (r.question) { out.questions += 1; bySender.set(r.sender, [...(bySender.get(r.sender) ?? []), r.id]); continue; }
    else out.info += 1;
    if (seen(r.id, r.recipient)) out.seen += 1;
  }
  if (!out.deferred && page?.more) {
    cursor = page.ids.at(-1) ?? cursor;
    out.deferred = true;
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
    const other = store.db.query(`SELECT 1 FROM msg_receipts WHERE message_id = ? AND recipient = ? AND state IN ('seen','accepted','rejected','done') AND NOT (source = 'loop-agent' AND reason = ?) LIMIT 1`).get(r.id, r.recipient, reason);
    if (!other) acks += store.db.query(`DELETE FROM msg_message_acks WHERE message_id = ? AND recipient = ? AND status = 'acked'`).run(r.id, r.recipient).changes;
  }
  const receipts = store.db.query(`DELETE FROM msg_receipts WHERE source = 'loop-agent' AND reason = ?`).run(reason).changes;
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

// ── the pass ─────────────────────────────────────────────────────────────────────────────────────────────────────────────

export interface OwnInboxPassReport extends OwnInboxReport {
  hands: OwnHandsReport;
  fold: FoldReport;
  disposition?: DisposeInboxReport;
  busRead: number;
  busAcked: string[];
}
export interface OwnInboxPassDeps extends Omit<OwnInboxDeps, 'context'> {
  readonly stateRoot: string;
  /** agent.yaml identity.voices (old addresses). */
  readonly aliases?: readonly string[];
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
}

/** One pass of everything above, in order. Never throws (each step fail-soft). */
export async function runOwnInboxPass(d: OwnInboxPassDeps): Promise<OwnInboxPassReport> {
  const st = require('../op-context-bus/seat-turn.js') as typeof import('../op-context-bus/seat-turn.js');
  const timed = <T>(name: string, fn: () => T): T => d.phases ? d.phases.time(name, fn) : fn();
  let bus: OwnBusRead = { text: null, blocks: [] };
  try { if (tickHasTime()) bus = timed('inbox.bus-read', () => st.seatBusDigests(d.stateRoot, { seat: d.address, now: d.now.getTime(), spaces: ownBusSpaces(d.space ?? d.l0), maxChars: OWN_BUS_MAX_CHARS })); } catch { /* fail-open */ }
  let disposition: DisposeInboxReport | undefined;
  const disposeMode = d.noFold || d.answerOnly ? 'off' : (d.disposeMode ?? 'auto');
  if (disposeMode !== 'off' && tickHasTime()) {
    try {
      const addresses = [...new Set([d.address, ...(d.aliases ?? [])].map(up))];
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
  const inbox = await timed('inbox.answer', () => answerOwnInbox({ ...d, context: bus.text }));
  const hands = !d.answerOnly && d.ladder && tickHasTime() ? await timed('inbox.hands', () => answerOwnHands({ address: d.address, store: d.store, now: d.now, ladder: d.ladder!, voice: d.voice, phases: d.phases })) : { open: 0, resolved: [], escalated: [], failed: [] };
  const fold = d.noFold || d.answerOnly ? { run: '', scanned: 0, info: 0, answered: 0, questions: 0, notes: [], seen: 0, handsClosed: 0 } : timed('inbox.fold', () => foldOwnBacklog({ max: d.foldMax, cursorFile: d.foldCursorFile, address: d.address, ...(d.aliases ? { aliases: d.aliases } : {}), store: d.store, now: d.now,
    ...(d.undoFile ? { undoFile: d.undoFile } : {}), ...(d.undoCommand ? { undoCommand: d.undoCommand } : {}) }));
  if (tickHasTime() && fold.seen && d.bus) {
    try {
      d.bus({ type: 'status', from: d.address, key: `own-inbox-fold:${d.address}:${fold.run}`, refs: fold.notes.slice(0, 6).map(id => `msg:${id}`),
        body: `${d.address} 우편함 정리: 오래된 정보성 ${fold.info}통 · 이미 답한 ${fold.answered}통 · 닫힌 ✋ ${fold.handsClosed}통 접음 · 창 밖 질문 ${fold.questions}통(보낸 이에게 한 통씩 ${fold.notes.length}통)${d.undoCommand ? ` · 되돌리기 ${d.undoCommand(fold.run)}` : ''}` }, d.l0);
    } catch { /* context only */ }
  }
  let busAcked: string[] = [];
  try { if (tickHasTime()) busAcked = st.ackSeatDigests(d.stateRoot, d.address, bus); } catch { busAcked = []; }
  const busRead = bus.blocks.filter(b => b.ackTo).length;
  return { ...inbox, hands, fold, ...(disposition ? { disposition } : {}), busRead, busAcked };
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
    const agents = own.readAgents(resolve(cardsRoot(), '..', '..'));
    const k = agents.findIndex(a => a.id === id);
    if (k < 0) return { address: fallback.address, aliases: [], l0: fallback.l0, space: fallback.l0 };
    let org = DEFAULT_ORG; try { org = loadOrgMap().org; } catch { org = DEFAULT_ORG; }
    const m = own.loopMembership([agents[k]!], org)[0]!;
    // a duty that names the agent itself (DEFAULT_ORG resource-supervision → GUARDIAN · release-supervision → RELEASE-ROCKET) is not
    // an L0 — the runtime's own supervisor (the caller's fallback) is
    const l0 = m.l0 && m.l0 !== m.address ? m.l0 : fallback.l0;
    return { address: m.address, aliases: [...(agents[k]!.voices ?? [])], l0, space: m.l0 === m.address && !agents[k]!.space ? fallback.l0 : m.space };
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

export async function liveOwnInboxPass(id: string, o: { stateRoot: string; now: Date; voice: (m: VoiceMessage) => Promise<OwnInboxVoice>; fallback: { address: string; l0: string }; max?: number; foldMax?: number; dbBusyMs?: number; phases?: PhaseClock; answerAfterId?: boolean; answerOnly?: boolean; acts?: boolean; /** The runtime's L0 (the card's supervisor) — wins over the membership's. */ l0?: string; openStore?: () => { store: MsgStore; close(): void } }): Promise<OwnInboxPassReport | null> {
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
      const argvDoor = doors.length ? async (m: Message) => {
        const match = dk.matchDoor(doors, { refs: m.refs ?? [] });
        if (!match) {
          // GUARDIAN-ACT-BODY: a ref in a door's namespace with no lever → «no act door» answered here, never the voice's «실행한다»
          const miss = dk.unmappedRef(doors, { refs: m.refs ?? [] });
          return miss ? { reply: miss.reply, refs: [`msg:${m.id}`, `door:${miss.door.id}:unmapped`] } : null;
        }
        const ports = (require('../kit/mail-act-door/live.js') as typeof import('../kit/mail-act-door/live.js')).liveDoorPorts({ agent: id, address: a.address, stateRoot: o.stateRoot, store, msgId: m.id });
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
      const door = o.acts !== false ? async (m: Message) => {
        if (a.address === 'BRD' && m.refs?.some(ref => ref === 'needs-contract' || ref.startsWith('contract-undo:'))) {
          const intake = require('../kit/contract-intake/index.js') as typeof import('../kit/contract-intake/index.js');
          // An unreadable right or ledger leaves the prescription pending, never with the voice.
          const retry = { retry: true, reply: '', refs: [] };
          try { return intake.contractMail(id, a.address, o.stateRoot, o.now, m) ?? retry; }
          catch { return retry; }
        }
        const spread = fanout ? fanout(m) : null;
        if (spread) return spread;
        return argvDoor ? await argvDoor(m) : null;
      } : undefined;
      return await runOwnInboxPass({ address: a.address, aliases: a.aliases, l0: o.l0 ?? a.l0, space: a.space, store, stateRoot: o.stateRoot, now: o.now, voice: (m) => o.voice(recipeVoiceMessage(m)), ...(door ? { door } : {}),
        max: o.max, foldMax: o.foldMax, phases: o.phases, answerOnly: o.answerOnly,
        ...(o.answerAfterId ? { answerAfterId: true, answerCursorFile: join(agentHome(o.stateRoot, id), 'inbox-answer-after.cursor') }
          : o.answerOnly ? {} : { answerCursorFile: join(agentHome(o.stateRoot, id), 'inbox-answer.cursor') }),
        ...(o.foldMax === undefined ? {} : { foldCursorFile: join(agentHome(o.stateRoot, id), 'inbox-fold.cursor') }), ...(ladder && o.acts !== false ? { ladder } : {}), ...(o.acts === false ? { noFold: true } : {}),
        bus: (item, space) => { const r = busPost(o.stateRoot, item, { space }); return r.kind === 'posted' ? r.entry.id : r.id; },
        undoFile: join(agentHome(o.stateRoot, id), 'inbox-fold.jsonl'),
        disposeLedgerFile: join(agentHome(o.stateRoot, id), 'backlog-disposition.jsonl'),
        undoCommand: (run) => `eln loop agent ${id} inbox undo ${run}` });
    } finally { if (opened) opened.close(); else store.close(); }
  } catch { return null; }
}

export type { Message };
