// COORD-QUESTION-LANE (대표 11-30 13:5x «처방 추천대로») — a sub-coordinator's or a loop agent's question to the HQ rides the HQ's
// eln TUI queue right after a person's input, and an unanswered one gets ONE «OP 가 아직 못 봄» reply to its asker.
//
// S: 11-30 COS asked OP (#232684) and waited 21 min — the question sat behind machine notices, promise digests and scheduled
//    wakes, and nothing told COS that OP had not seen it.
// C: the queue ranked crown / person (0) and the CEO proxy (1) above every other notice and left a coordinator's question in
//    arrival order with the machine traffic. HUMAN-INPUT-FIRST (#40976) fixed the same shape for a person's line.
// Q: how does a waiting coordinator get OP's next free turn — and hear, without anyone escalating, that OP has not looked yet?
// A: ① the notice producer gives a coordinator question `mailRank` 2 (person 0 · proxy 1 · this lane 2 · the rest 3) and a turn
//    of its own (never the passive digest) · ② the HQ's minute tick sweeps its unacked coordinator questions: past `sla_min`
//    with no reply → ONE reply to the asker from the lane's own address (deduped per question · not an incident · not COS).
//    Values: graphs/policies/coord-question-lane.yaml.
//
// 세 얼굴: 관측 = `coord-question.sla-reply {id, asker, waitedMin}` (debug log) ⊕ the reply row (provenance coord-question-wait:<id>) /
//          판단 근거 = coord-question-lane.yaml ⊕ upward-mail.yaml sub_coordinators ⊕ the loop-agent cards /
//          수복과 인계 = the asker knows its question waits (no re-raise · no COS hop) · OP's own 10-min banner is untouched.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import type { MsgStore } from '../msg/msg-store.js';

export const COORD_QUESTION_LANE_FILE = join(import.meta.dir, '../../graphs/policies/coord-question-lane.yaml');
/** The queue rank of a coordinator question (queue.ts deliveryOrder: 0 person/crown · 1 proxy · 2 this lane · 3 the rest). */
export const COORD_QUESTION_RANK = 2 as const;
export const COORD_QUESTION_WAIT_KEY = (id: number): string => `coord-question-wait:${id}`;

export interface CoordQuestionPolicy {
  readonly hq: string;
  readonly extraSenders: ReadonlySet<string>;
  readonly kinds: ReadonlySet<string>;
  readonly intents: ReadonlySet<string>;
  readonly slaMs: number;
  readonly sweepWindowMs: number;
  readonly replySender: string;
  readonly replyBody: string;
}

const up = (v: unknown): string => (typeof v === 'string' ? v.trim().toUpperCase() : '');
const low = (v: unknown): string => (typeof v === 'string' ? v.trim().toLowerCase() : '');
const words = (v: unknown, f: (x: unknown) => string): Set<string> => new Set(Array.isArray(v) ? v.map(f).filter(Boolean) : []);
const minutes = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v * 60_000 : null);

/** Parse the policy. Any required field missing → null (the lane is off: ordinary rank · no SLA replies). */
export function coordQuestionPolicyFrom(raw: unknown): CoordQuestionPolicy | null {
  if (!raw || typeof raw !== 'object') return null;
  const y = raw as Record<string, unknown>;
  const q = (y.question ?? {}) as Record<string, unknown>;
  const r = (y.reply ?? {}) as Record<string, unknown>;
  const hq = up(y.hq); const slaMs = minutes(y.sla_min); const sweepWindowMs = minutes(y.sweep_window_min);
  const replySender = up(r.sender); const replyBody = typeof r.body === 'string' ? r.body.trim() : '';
  const kinds = words(q.kinds, low); const intents = words(q.intents, low);
  if (!hq || !slaMs || !sweepWindowMs || !replySender || replySender === hq || !replyBody || (kinds.size === 0 && intents.size === 0)) return null;
  return { hq, extraSenders: words(y.extra_senders, up), kinds, intents, slaMs, sweepWindowMs, replySender, replyBody };
}

let cached: { at: number; policy: CoordQuestionPolicy | null } | null = null;
/** The live policy (re-read at most once a minute) · null = off. */
export function readCoordQuestionPolicy(path = COORD_QUESTION_LANE_FILE, now = Date.now()): CoordQuestionPolicy | null {
  if (path === COORD_QUESTION_LANE_FILE && cached && now - cached.at < 60_000) return cached.policy;
  let policy: CoordQuestionPolicy | null;
  try { policy = coordQuestionPolicyFrom(parseYaml(readFileSync(path, 'utf8'))); } catch { policy = null; }
  if (path === COORD_QUESTION_LANE_FILE) cached = { at: now, policy };
  return policy;
}

export interface CoordSenders { readonly subCoordinators: ReadonlySet<string>; readonly loopAgents: ReadonlySet<string> }

/** Who may ask in this lane: upward-mail.yaml sub_coordinators ⊕ the loop-agent card addresses (graphs/loop-agents). Never throws. */
export function liveCoordSenders(): CoordSenders {
  let subCoordinators: ReadonlySet<string> = new Set();
  let loopAgents: ReadonlySet<string> = new Set();
  try { subCoordinators = (require('../kit/mail-route/upward-mail.js') as typeof import('../kit/mail-route/upward-mail.js')).readUpwardMailPolicy()?.subCoordinators ?? new Set(); } catch { /* none */ }
  try { loopAgents = (require('../kit/mail-route/system-senders.js') as typeof import('../kit/mail-route/system-senders.js')).liveLoopCardSenders(); } catch { /* none */ }
  return { subCoordinators, loopAgents };
}

export interface CoordQuestionInput { readonly from: string; readonly to?: string | null; readonly kind?: string | null; readonly intent?: string | null }

/** A coordinator question to the HQ: addressed to the HQ · from a sub-coordinator / loop agent / extra sender · a question kind or intent. Pure. */
export function isCoordQuestion(m: CoordQuestionInput, p: CoordQuestionPolicy | null, s: CoordSenders): boolean {
  if (!p || up(m.to) !== p.hq) return false;
  const from = up(m.from);
  if (!from || from === p.hq || from === p.replySender) return false;
  if (!(s.subCoordinators.has(from) || s.loopAgents.has(from) || p.extraSenders.has(from))) return false;
  return p.kinds.has(low(m.kind)) || p.intents.has(low(m.intent));
}

/** The producer's call: the live policy ⊕ live senders (cached by their own readers). Never throws. */
export function isLiveCoordQuestion(m: CoordQuestionInput): boolean {
  try {
    const p = readCoordQuestionPolicy();
    if (!p || up(m.to) !== p.hq || (!p.kinds.has(low(m.kind)) && !p.intents.has(low(m.intent)))) return false;
    const from = up(m.from);
    if (!from || from === p.hq || from === p.replySender) return false;
    if (p.extraSenders.has(from)) return true;
    return isCoordQuestion(m, p, liveCoordSenders());
  } catch { return false; }
}

export const coordQuestionWaitBody = (p: CoordQuestionPolicy, id: number, waitedMin: number): string =>
  p.replyBody.replaceAll('{waited}', String(waitedMin)).replaceAll('{id}', String(id));

export interface SlaReply { readonly id: number; readonly asker: string; readonly waitedMin: number; readonly replyId: number }

/**
 * The HQ's minute tick: every unacked coordinator question to `seat` (= the policy's HQ) older than `sla_min` and younger than
 * `sweep_window_min` with no reply from the HQ → ONE reply to its asker from the lane's address (deduped per question id).
 * Another seat · no policy → nothing. Returns the replies written this call.
 */
export function sweepCoordQuestionSla(store: MsgStore, seat: string, nowMs: number, deps: { policy?: CoordQuestionPolicy | null; senders?: CoordSenders; log?: (event: string, data: Record<string, unknown>) => void } = {}): SlaReply[] {
  const p = deps.policy === undefined ? readCoordQuestionPolicy() : deps.policy;
  if (!p || up(seat) !== p.hq) return [];
  const senders = deps.senders ?? liveCoordSenders();
  const { appendOnce } = require('../msg/hand-raise-ladder.js') as typeof import('../msg/hand-raise-ladder.js');
  const { replyMatch } = require('../msg/msg-wait-contract.js') as typeof import('../msg/msg-wait-contract.js');
  const out: SlaReply[] = [];
  for (const m of store.list(p.hq, store.getCursor(p.hq), 1000)) {
    const age = nowMs - Date.parse(m.createdAt);
    if (!(age >= p.slaMs && age <= p.sweepWindowMs)) continue;
    if (!isCoordQuestion({ from: m.from, to: m.to, kind: m.kind ?? null, intent: m.intent ?? null }, p, senders)) continue;
    if (replyMatch(store, { id: m.id, from: m.from, to: p.hq })) continue; // OP answered (linked or any later mail to the asker)
    const waitedMin = Math.floor(age / 60_000);
    const w = appendOnce(store, COORD_QUESTION_WAIT_KEY(m.id), () => ({
      from: p.replySender, to: up(m.from), kind: 'info', intent: 'info', replyTo: m.id,
      refs: [COORD_QUESTION_WAIT_KEY(m.id), `question:${m.id}`], body: coordQuestionWaitBody(p, m.id, waitedMin),
    }));
    if (!w.fresh) continue;
    out.push({ id: m.id, asker: up(m.from), waitedMin, replyId: w.mail.id });
    try { deps.log?.('coord-question.sla-reply', { id: m.id, asker: up(m.from), waitedMin, replyId: w.mail.id }); } catch { /* observe only */ }
  }
  return out;
}
