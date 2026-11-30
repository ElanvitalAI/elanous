// kit/hand-memory — ✋ 답 = 기억 (HAND-ANSWER-MEMORY · 0.4.1 · 대표 11-30 17:5x). Pure half: policy · fingerprint · cards ·
// recall · promotion candidates · the auto-answer row. The ledger half (decision ledger append · ✋ outcome row) is live.ts.
// Vocabulary and numbers = graphs/policies/hand-answer-memory.yaml (S·C·Q·A there).
//
// 지문 = {자리 꼴 · 칸 · 뿌리 꼴}: 자리 꼴 = kit/qa-ledger roleOf(blocked seat) (HAND-01 → HAND) · 칸 = the ✋'s ask identity
// cell (`hand-ask:<root>:<cell>` — kit/mail-route handAskRef) else the policy's any-cell word · 뿌리 꼴 = reason[/cause] (the
// structured refs — the 11-28 seed ledger writes the same form). Exact match only; never inferred from the ✋ prose.
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parse } from 'yaml';
import { roleOf } from '../qa-ledger/ledger.js';

export const HAND_MEMORY_POLICY_FILE = resolve(import.meta.dir, '../../../graphs/policies/hand-answer-memory.yaml');

export interface HandMemoryPolicy {
  readonly version: number;
  readonly actor: string;
  readonly ledgerSeat: string;
  readonly anyCell: string;
  readonly reasons: readonly string[];
  readonly neverCauses: readonly string[];
  readonly neverCells: readonly string[];
  readonly neverUrgency: readonly string[];
  readonly sameAnswerShareMin: number;
  readonly ttlMs: number;
  readonly promoteMin: number;
  readonly learnWindowMs: number;
  readonly neverLearnBy: readonly string[];
  readonly seed: { readonly file: string; readonly types: readonly string[]; readonly outcomes: readonly string[] };
}

const strings = (v: unknown, name: string): string[] => {
  if (!Array.isArray(v) || v.some((x) => typeof x !== 'string')) throw new Error(`hand-answer-memory policy: ${name} must be a list of words`);
  return v as string[];
};
const num = (v: unknown, name: string): number => {
  if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0) throw new Error(`hand-answer-memory policy: ${name} must be a positive number`);
  return v;
};
const word = (v: unknown, name: string): string => {
  if (typeof v !== 'string' || !v.trim()) throw new Error(`hand-answer-memory policy: ${name} is required`);
  return v.trim();
};

/** Every number and word from the file — a missing one is refused (no defaults in code). */
export function parseHandMemoryPolicy(doc: unknown): HandMemoryPolicy {
  const d = (doc ?? {}) as Record<string, Record<string, unknown> | unknown>;
  const sec = (k: string): Record<string, unknown> => {
    const s = d[k];
    if (!s || typeof s !== 'object') throw new Error(`hand-answer-memory policy: ${k} is required`);
    return s as Record<string, unknown>;
  };
  const fp = sec('fingerprint'); const a = sec('answer'); const p = sec('promote'); const l = sec('learn'); const s = sec('seed');
  const share = num(a.same_answer_share_min, 'answer.same_answer_share_min');
  if (share > 1) throw new Error('hand-answer-memory policy: answer.same_answer_share_min must be ≤ 1');
  return {
    version: num(d.version, 'version'),
    actor: word(d.actor, 'actor').toUpperCase(),
    ledgerSeat: word(d.ledger_seat, 'ledger_seat').toUpperCase(),
    anyCell: word(fp.any_cell, 'fingerprint.any_cell'),
    reasons: strings(a.reasons, 'answer.reasons'),
    neverCauses: strings(a.never_causes, 'answer.never_causes'),
    neverCells: strings(a.never_cells, 'answer.never_cells'),
    neverUrgency: strings(a.never_urgency, 'answer.never_urgency'),
    sameAnswerShareMin: share,
    ttlMs: num(a.ttl_days, 'answer.ttl_days') * 24 * 60 * 60_000,
    promoteMin: num(p.min_same_answer, 'promote.min_same_answer'),
    learnWindowMs: num(l.window_h, 'learn.window_h') * 60 * 60_000,
    neverLearnBy: strings(l.never_by, 'learn.never_by').map((x) => x.toUpperCase()),
    seed: { file: word(s.file, 'seed.file'), types: strings(s.types, 'seed.types'), outcomes: strings(s.outcomes, 'seed.outcomes') },
  };
}

export function readHandMemoryPolicy(file = HAND_MEMORY_POLICY_FILE): HandMemoryPolicy {
  if (!existsSync(file)) throw new Error(`hand-answer-memory policy: no ${file}`);
  return parseHandMemoryPolicy(parse(readFileSync(file, 'utf8')) as unknown);
}

/** policyVersion of an auto-answer row: the file version ⊕ a short content hash (a changed table is a new version). */
export function policyVersionOf(policy: HandMemoryPolicy): string {
  let h = 0;
  for (const ch of JSON.stringify(policy)) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return `v${policy.version}-${h.toString(16).padStart(8, '0')}`;
}

// ── fingerprint ─────────────────────────────────────────────────────────────────────────────────────────────────────

export interface HandFingerprint { readonly seatShape: string; readonly cell: string; readonly rootShape: string }

const refValue = (refs: readonly string[], prefix: string): string | undefined => refs.find((r) => r.startsWith(prefix))?.slice(prefix.length);

/** The cell of a ✋ from its ask identity `hand-ask:<root>:<cell>` (a re-raise `…:after-<n>` keeps the cell). */
export function askCellOf(refs: readonly string[]): string | undefined {
  const ask = refValue(refs, 'hand-ask:');
  if (!ask) return undefined;
  const parts = ask.split(':');
  return parts[1]?.trim() ? parts[1]!.trim().toUpperCase() : undefined;
}

/** A re-raise after an answer did not unblock (`hand-ask:<root>:<cell>:after-<n>`): never answered from memory again. */
export const isReraise = (refs: readonly string[]): boolean => (refValue(refs, 'hand-ask:') ?? '').split(':').some((p) => p.startsWith('after-'));

export function fingerprintOf(input: { readonly seat: string; readonly reason: string; readonly cause?: string | null; readonly cell?: string | null }, policy: Pick<HandMemoryPolicy, 'anyCell'>): HandFingerprint {
  const reason = input.reason.trim();
  const cause = input.cause?.trim();
  return {
    seatShape: roleOf(input.seat),
    cell: input.cell?.trim() ? input.cell.trim().toUpperCase() : policy.anyCell,
    rootShape: reason.includes('/') || !cause ? reason : `${reason}/${cause}`,
  };
}

/** The ✋ mail form: refs seat: · reason: · cause: · hand-ask: (the blocked seat falls back to the sender). */
export function fingerprintOfRefs(sender: string, refs: readonly string[], policy: Pick<HandMemoryPolicy, 'anyCell'>): HandFingerprint {
  return fingerprintOf({ seat: refValue(refs, 'seat:') ?? sender, reason: refValue(refs, 'reason:') ?? '', cause: refValue(refs, 'cause:') ?? null, cell: askCellOf(refs) ?? null }, policy);
}

export const scopeOf = (f: HandFingerprint): string => `hand:${f.seatShape}|${f.cell}|${f.rootShape}`;

export function fingerprintOfScope(scope: string): HandFingerprint | null {
  if (!scope.startsWith('hand:')) return null;
  const [seatShape, cell, rootShape] = scope.slice(5).split('|');
  return seatShape && cell && rootShape ? { seatShape, cell, rootShape } : null;
}

// ── policy (the scope of an auto answer) ───────────────────────────────────────────────────────────────────────────

export type PolicyVerdict = { readonly ok: true } | { readonly ok: false; readonly why: string };

/** In policy = the reason is listed · the cause is not a never-cause · the cell is known (not a never-cell) · no never-urgency · not a person-only ✋ · not a re-raise. */
export function inPolicy(input: { readonly fingerprint: HandFingerprint; readonly refs: readonly string[]; readonly ceoOnly: boolean }, policy: HandMemoryPolicy): PolicyVerdict {
  const [reason, cause] = input.fingerprint.rootShape.split('/');
  if (input.ceoOnly) return { ok: false, why: 'person-only ✋ (money · security · irreversible · policy · direction call)' };
  if (!policy.reasons.includes(reason ?? '')) return { ok: false, why: `reason ${reason || '-'} is not in answer.reasons` };
  if (cause && policy.neverCauses.includes(cause)) return { ok: false, why: `cause ${cause} needs its owner` };
  if (policy.neverCells.includes(input.fingerprint.cell)) return { ok: false, why: `cell ${input.fingerprint.cell}: no cell, no context` };
  const urgency = refValue(input.refs, 'urgency:');
  if (urgency && policy.neverUrgency.includes(urgency)) return { ok: false, why: `urgency ${urgency}` };
  if (isReraise(input.refs)) return { ok: false, why: 're-raise: an earlier answer did not unblock' };
  return { ok: true };
}

// ── cards ───────────────────────────────────────────────────────────────────────────────────────────────────────────

/** One remembered answer: a resolved ✋ (source) ⊕ its fingerprint ⊕ who answered and when. id = the ledger row id. */
export interface HandCard {
  readonly id: string;
  readonly fingerprint: HandFingerprint;
  readonly answer: string;
  readonly answeredBy: string;
  readonly answeredAt: string;
  /** `msg:<root ✋ id>` (live) · `seed:<id>` (the 11-28 ledger) */
  readonly source: string;
}

/** The answer as remembered: one line · the ladder header «[✋ RESOLVED · X]» and an owner/deadline prefix dropped. */
export function normalizeAnswer(text: string): string {
  return text.replace(/^\s*\[✋ [^\]]*\]\s*/u, '').replace(/^owner \S+ · by \S+ ·\s*/u, '').replace(/\s+/gu, ' ').trim();
}

const same = (a: HandFingerprint, b: HandFingerprint): boolean => a.seatShape === b.seatShape && a.cell === b.cell && a.rootShape === b.rootShape;

export type Recall =
  | { readonly kind: 'answer'; readonly answer: string; readonly card: HandCard; readonly sources: readonly HandCard[]; readonly share: number }
  | { readonly kind: 'miss' }
  | { readonly kind: 'conflict'; readonly answers: number; readonly topShare: number }
  | { readonly kind: 'waiting'; readonly answer: string };

/**
 * The memory's answer for `fingerprint`: the live cards (younger than the ttl) of the same fingerprint, grouped by answer; the top
 * answer answers when its share ≥ same_answer_share_min. A top answer that keeps the hand waiting (HOLD · 대기 without owner ⊕
 * deadline — the ladder's leader contract) is never replayed. `card` = the latest card of that answer (출처).
 */
export function recallAnswer(fingerprint: HandFingerprint, cards: readonly HandCard[], input: { readonly nowMs: number; readonly keepsWaiting: (text: string) => boolean }, policy: HandMemoryPolicy): Recall {
  const live = cards.filter((c) => same(c.fingerprint, fingerprint) && c.answer.trim() && Number.isFinite(Date.parse(c.answeredAt))
    && input.nowMs - Date.parse(c.answeredAt) <= policy.ttlMs && Date.parse(c.answeredAt) <= input.nowMs);
  if (!live.length) return { kind: 'miss' };
  const groups = groupByAnswer(live);
  const top = groups[0]!;
  const share = top.cards.length / live.length;
  if (share < policy.sameAnswerShareMin) return { kind: 'conflict', answers: groups.length, topShare: share };
  if (input.keepsWaiting(top.answer)) return { kind: 'waiting', answer: top.answer };
  const sorted = [...top.cards].sort((a, b) => b.answeredAt.localeCompare(a.answeredAt) || b.id.localeCompare(a.id));
  return { kind: 'answer', answer: top.answer, card: sorted[0]!, sources: sorted, share };
}

function groupByAnswer(cards: readonly HandCard[]): { answer: string; cards: HandCard[] }[] {
  const m = new Map<string, HandCard[]>();
  for (const c of cards) { const k = normalizeAnswer(c.answer); (m.get(k) ?? m.set(k, []).get(k)!).push(c); }
  return [...m.entries()].map(([answer, cs]) => ({ answer, cards: cs }))
    .sort((a, b) => b.cards.length - a.cards.length || a.answer.localeCompare(b.answer));
}

export interface PromotionCandidate { readonly scope: string; readonly answer: string; readonly count: number; readonly answerers: readonly string[]; readonly sources: readonly string[] }

/** «같은 답 3회 이상 = 정책 승격 후보» — per fingerprint, each answer given ≥ promote.min_same_answer times (distinct sources). */
export function promotionCandidates(cards: readonly HandCard[], policy: Pick<HandMemoryPolicy, 'promoteMin'>): PromotionCandidate[] {
  const byScope = new Map<string, HandCard[]>();
  for (const c of cards) { const k = scopeOf(c.fingerprint); (byScope.get(k) ?? byScope.set(k, []).get(k)!).push(c); }
  const out: PromotionCandidate[] = [];
  for (const [scope, cs] of byScope) {
    for (const g of groupByAnswer(cs)) {
      const sources = [...new Set(g.cards.map((c) => c.source))];
      if (sources.length < policy.promoteMin) continue;
      out.push({ scope, answer: g.answer, count: sources.length, answerers: [...new Set(g.cards.map((c) => c.answeredBy))].sort(), sources });
    }
  }
  return out.sort((a, b) => b.count - a.count || a.scope.localeCompare(b.scope));
}

// ── ledger rows (decision ledger seat-recorded · refs carry the structure) ─────────────────────────────────────────

export const CARD_REF = 'hand-memory:card';
export const AUTO_REF = 'hand-memory:auto';

export interface SeatRecordLike { readonly id: string; readonly title: string; readonly decision: string; readonly recordedAt?: string; readonly refs?: readonly string[] }

/** The decision-ledger input of one card (title · decision = the answer · refs = scope ⊕ source ⊕ who ⊕ when). The title names the
 *  source: the ledger refuses a second row with the same title ⊕ decision ⊕ a shared ref (same answer · same scope = many cards). */
export function cardRecordInput(card: Omit<HandCard, 'id'>, policy: HandMemoryPolicy): { title: string; decision: string; delegation: string; refs: string[] } {
  return {
    title: `✋ 답 기억 카드 · ${scopeOf(card.fingerprint)} · ${card.source}`,
    decision: normalizeAnswer(card.answer),
    delegation: `HAND-ANSWER-MEMORY ${policyVersionOf(policy)}`,
    refs: [CARD_REF, `scope:${scopeOf(card.fingerprint)}`, `source:${card.source}`, `answered-by:${card.answeredBy.toUpperCase()}`, `answered-at:${card.answeredAt}`],
  };
}

export function cardOfRecord(r: SeatRecordLike): HandCard | null {
  const refs = r.refs ?? [];
  if (!refs.includes(CARD_REF)) return null;
  const fp = fingerprintOfScope(refValue(refs, 'scope:') ?? '');
  const source = refValue(refs, 'source:'); const by = refValue(refs, 'answered-by:'); const at = refValue(refs, 'answered-at:');
  if (!fp || !source || !by || !at) return null;
  return { id: r.id, fingerprint: fp, answer: r.decision, answeredBy: by, answeredAt: at, source };
}

/** OP minimum contract (11-29): {scope, action, policyVersion, HEAD, actor, sourceDecisionId} ⊕ the ✋ it answered. */
export interface AutoAnswerRow { readonly scope: string; readonly action: 'resolve'; readonly policyVersion: string; readonly head: string; readonly actor: string; readonly sourceDecisionId: string; readonly handMsgId: number }

export function autoRecordInput(row: AutoAnswerRow, answer: string): { title: string; decision: string; delegation: string; refs: string[] } {
  return {
    title: `✋ 기억 자동답 · ${row.scope} · #${row.handMsgId}`,
    decision: normalizeAnswer(answer),
    delegation: `HAND-ANSWER-MEMORY ${row.policyVersion}`,
    refs: [AUTO_REF, `scope:${row.scope}`, `action:${row.action}`, `policy-version:${row.policyVersion}`, `head:${row.head}`, `actor:${row.actor}`,
      `source-decision:${row.sourceDecisionId}`, `hand-msg:${row.handMsgId}`],
  };
}

export function autoRowOfRecord(r: SeatRecordLike): AutoAnswerRow | null {
  const refs = r.refs ?? [];
  if (!refs.includes(AUTO_REF)) return null;
  const scope = refValue(refs, 'scope:'); const policyVersion = refValue(refs, 'policy-version:'); const head = refValue(refs, 'head:');
  const actor = refValue(refs, 'actor:'); const sourceDecisionId = refValue(refs, 'source-decision:'); const msg = Number(refValue(refs, 'hand-msg:'));
  if (!scope || !policyVersion || !head || !actor || !sourceDecisionId || !Number.isSafeInteger(msg)) return null;
  return { scope, action: 'resolve', policyVersion, head, actor, sourceDecisionId, handMsgId: msg };
}

/** The resolve text the blocked seat receives: the remembered answer ⊕ 출처 (원래 답한 자리 · 시각 · 카드). */
export function memoryAnswerText(recall: Extract<Recall, { kind: 'answer' }>): string {
  const at = recall.card.answeredAt.slice(0, 16).replace('T', ' ');
  return `${recall.answer} · (기억 답 · 출처 ${recall.card.answeredBy} ${at}Z · 카드 ${recall.card.id} · 같은 답 ${recall.sources.length}회)`;
}

// ── seed (the 11-28 hands ledger) ──────────────────────────────────────────────────────────────────────────────────

export interface SeedRow { readonly id?: number; readonly type?: string; readonly from?: string; readonly cell?: string; readonly reason?: string; readonly answer?: string; readonly answeredBy?: string; readonly raisedAt?: string; readonly ttaMin?: number; readonly outcome?: string }

/** Seed rows → cards (answered · listed outcome and type · structured from/reason). answeredAt = raisedAt ⊕ ttaMin. */
export function seedCards(rows: readonly SeedRow[], policy: HandMemoryPolicy): Omit<HandCard, 'id'>[] {
  const out: Omit<HandCard, 'id'>[] = [];
  for (const r of rows) {
    if (!r || !policy.seed.types.includes(r.type ?? '') || !policy.seed.outcomes.includes(r.outcome ?? '')) continue;
    if (!r.from || !r.reason || !r.answer?.trim() || !r.answeredBy || !r.raisedAt || !Number.isSafeInteger(r.id)) continue;
    const raised = Date.parse(r.raisedAt);
    if (!Number.isFinite(raised)) continue;
    const at = new Date(raised + Math.max(0, Number(r.ttaMin) || 0) * 60_000).toISOString();
    const cell = r.cell && r.cell !== policy.anyCell ? r.cell : null;
    out.push({ fingerprint: fingerprintOf({ seat: r.from, reason: r.reason, cell }, policy), answer: normalizeAnswer(r.answer), answeredBy: r.answeredBy.toUpperCase(), answeredAt: at, source: `seed:${r.id}` });
  }
  return out;
}
