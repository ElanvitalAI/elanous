// LOOP-TAB-PARITY · 첫 걸음(COS) — a loop agent's OWN inbox, read and answered like a tab's (대표 11-30 07:5x «COS 도 탭처럼 루프
// 에이전트와 소통할 수 있는지 갭 확인하고 진행»). The one shared door every carded loop agent's tick already passes (`eln loop agent
// <id> tick` → this) — no agent-specific TS: COS (the OP chief of staff) is its first user, HAND-STEWARD · TRAIN-MANAGER ·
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
import type { Message, MsgStore } from '../msg/msg-store.js';
import type { VoiceMessage } from './runtime.js';

/** Mail older than this is not answered by the door (a stale question is the L0's). */
export const OWN_INBOX_LOOKBACK_MS = 6 * 3_600_000; // not-policy: the door's window, unchanged from the v2 shell (live.ts mailInbox)
/** Answers per tick (the voice is one LLM turn each). */
export const OWN_INBOX_MAX_PER_TICK = 5; // not-policy: unchanged from the v2 shell
/** One reply line at most this long (tabs: 287–559 chars on average · LOOP-TAB-PARITY ⓓ). */
export const OWN_INBOX_REPLY_MAX = 700; // not-policy: a display bound

export interface OwnInboxVoice { readonly reply: string; readonly refs: readonly string[]; readonly folded: boolean; readonly escalated?: boolean }
export interface OwnInboxDeps {
  readonly address: string;
  readonly store: MsgStore;
  /** The L0 seat — its bus space receives the agent's decisions and commitments. */
  readonly l0: string;
  /** One voice turn on one mail (the shell: voiceAgent). */
  voice(msg: VoiceMessage): Promise<OwnInboxVoice>;
  /** One typed bus item (idempotent by key) — the shell: op-context-bus busPost in `space`. Absent = no bus writes. */
  bus?(item: { type: 'decision' | 'commitment' | 'status'; from: string; body: string; refs: string[]; key: string; owner?: string; doneWhen?: string }, space: string): string | null;
  readonly now: Date;
  readonly max?: number;
  /** The agent's bus digest for this tick (readOwnBus) — rides each voice turn as read-only context, like a tab's turn. */
  readonly context?: string | null;
}
export interface OwnInboxReport { read: number; answered: number; seen: number; bus: string[]; failed: number[] }

const flat = (s: string): string => s.replace(/\s*\n+\s*/gu, ' · ').replace(/[ \t]+/gu, ' ').trim();
const cut = (s: string, n: number): string => (s.length <= n ? s : `${s.slice(0, n - 1)}…`);
const isHand = (m: Pick<Message, 'refs'>): boolean => (m.refs ?? []).some(r => r.startsWith('block:'));
/** COS 문 rows (another seat's mail the door moved here) are the agent body's queue, not a question to the agent. */
const isDoorRow = (m: Pick<Message, 'refs'>): boolean => (m.refs ?? []).some(r => r.startsWith('door-tier:'));

/** A question by its structured fields only (never the text): request · decision intent, or a request · question · decision kind. */
const QUESTION_SQL = `(m.intent IN ('request','decision') OR m.kind IN ('request','question','decision'))`;

/** The mails the door owes an answer: to `address`, not from it, newest window, no reply from it yet, not a ✋. Pure read.
 *  LOOP-TAB-PARITY step 2 (SLA): questions first, newest first — a backlog never starves a fresh question (11-30: JUDGE-BUTLER read
 *  oldest-first and answered 0 of 131 questions inside 15 min); what falls out of the window is folded by `foldOwnBacklog`. */
export function pendingOwnMail(store: MsgStore, address: string, nowMs: number, max = OWN_INBOX_MAX_PER_TICK): Message[] {
  const rows = store.db.query(`SELECT id FROM msg_messages m WHERE recipient = ? AND sender != ? AND created_at >= ?
    AND (m.refs_json IS NULL OR (m.refs_json NOT LIKE '%"door-tier:%' AND m.refs_json NOT LIKE '%"block:%'))
    AND NOT EXISTS (SELECT 1 FROM msg_messages r WHERE r.sender = ? AND r.reply_to = m.id) ORDER BY CASE WHEN ${QUESTION_SQL} THEN 0 ELSE 1 END, id DESC LIMIT 40`)
    .all(address, address, new Date(nowMs - OWN_INBOX_LOOKBACK_MS).toISOString(), address) as Array<{ id: number }>;
  return rows.map(r => store.getMessage(r.id)).filter((m): m is Message => !!m && !isHand(m) && !isDoorRow(m)).slice(0, max);
}

/** The reply as one line that names the mail it answers (`근거 msg:<id>`). Pure. */
export function oneLineReply(reply: string, msgId: number): string {
  const line = flat(reply.replace(/\n— 근거: [^\n]*$/u, '')) || '(빈 답)';
  const cite = `근거 msg:${msgId}`;
  return line.includes(`msg:${msgId}`) ? cut(line, OWN_INBOX_REPLY_MAX) : `${cut(line, OWN_INBOX_REPLY_MAX - cite.length - 3)} · ${cite}`;
}

/** What an answered mail leaves on the bus — structured fields only. Pure. */
export function busItemFor(m: Pick<Message, 'intent' | 'kind' | 'doneWhen'>): 'decision' | 'commitment' | null {
  if (m.intent === 'decision' || m.kind === 'decision') return 'decision';
  if ((m.intent === 'request' || m.kind === 'request') && m.doneWhen?.trim()) return 'commitment';
  return null;
}

const receipt = (store: MsgStore, id: number, recipient: string, state: 'delivered' | 'seen'): boolean => {
  try { return store.recordReceipt({ messageId: id, recipient, state, source: 'loop-agent' }).recorded; } catch { return false; }
};

/** Answer the agent's own inbox once (≤ max per tick). Never throws. */
export async function answerOwnInbox(d: OwnInboxDeps): Promise<OwnInboxReport> {
  const out: OwnInboxReport = { read: 0, answered: 0, seen: 0, bus: [], failed: [] };
  let mails: Message[] = [];
  try { mails = pendingOwnMail(d.store, d.address, d.now.getTime(), d.max ?? OWN_INBOX_MAX_PER_TICK); } catch { return out; }
  for (const m of mails) {
    out.read += 1;
    receipt(d.store, m.id, d.address, 'delivered');
    let v: OwnInboxVoice;
    const body = d.context ? `${m.body}\n\n${d.context}` : m.body;
    try { v = await d.voice({ id: m.id, from: m.from, body, at: m.createdAt, channel: 'mail', thread: `mail:${m.from}` }); }
    catch { out.failed.push(m.id); continue; }
    let replyId: number;
    try {
      replyId = d.store.post({ from: d.address, to: m.from, body: oneLineReply(v.reply, m.id), kind: 'reply', replyTo: m.id,
        refs: [`msg:${m.id}`, ...v.refs.filter(r => r !== `mail:${m.id}`)].slice(0, 12) }, { dedupe: false }).id;
    } catch { out.failed.push(m.id); continue; }
    out.answered += 1;
    if (receipt(d.store, m.id, d.address, 'seen')) out.seen += 1;
    const type = v.folded ? null : busItemFor(m);
    if (type && d.bus) {
      const head = type === 'decision' ? `${m.from} 결정 요청 #${m.id} → ${d.address} 답 #${replyId}` : `${m.from} 요청 #${m.id} → ${d.address} 맡음 · 답 #${replyId}`;
      try {
        const id = d.bus({ type, from: d.address, body: `${head}: ${cut(flat(v.reply), 300)}`, refs: [`msg:${m.id}`, `msg:${replyId}`], key: `own-inbox:${d.address}:${m.id}`,
          ...(type === 'commitment' ? { owner: d.address, doneWhen: m.doneWhen! } : {}) }, d.l0);
        if (id) out.bus.push(`${type}:${id}`);
      } catch { /* the reply is the fact; the bus item is context */ }
    }
  }
  return out;
}
