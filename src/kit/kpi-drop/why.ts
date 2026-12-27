// kit/kpi-drop why loop — KPI-WHY «왜?» 카드 (대표 12-02 22:0x «KPI 하락의 왜를 단계 주인에게 묻는다 · 답은 한 줄 ·
// 무답은 OP · 같은 원인 반복은 상류 칸») — kit/kpi-drop 판정 위의 순수 함수. 파일 I/O·우편은 why-live.ts 하나가 한다.
//
// S: 12-02 저녁 — kpi-drop 사건은 «하락했다» 까지만 말했고 «왜» 는 LLM 턴의 재량이었다. 같은 병목이 반복돼도
//    위로 올라가는 구조 칸은 없었다.
// C: 사건 열림과 원인 질문 사이에 강제가 없었다 — 코드가 채우지 않으면 LLM 은 빼먹는다.
// Q: 하락마다 왜를 묻고 · 답 형식을 강제하고 · 무답을 승격하고 · 반복 원인을 상류로 올리려면?
// A: 이 순수 함수들 — 주인은 liaison-map 한 장(kpi_tree 단계 → R&R A)에서 파생(중복 선언 0) · 답은 세 요소
//    (원인·행동·근거) 모자라면 답이 아니다 · 모든 기한·횟수는 graphs/policies/kpi-why.yaml 의 값이다.
import { parse } from 'yaml';
import { KPI_LABEL, type DroppedKpi, type TpRow } from './index.js';
import { weakestOwner, type LiaisonMap, type Situation } from '../liaison/index.js';

export const KPI_WHY_SCHEMA = 'kpi-why/1';
export const whyCardKey = (incident: string): string => `kpi-why-card:${incident}`;
export const KPI_WHY_UPSTREAM_PREFIX = 'kpi-why-upstream:';

export interface KpiWhyPolicy {
  /** The «왜?» card's reply deadline (minutes) — stamped on the request mail. */
  readonly whyReplyDeadlineMin: number;
  /** No answer this many minutes → the card escalates to OP as a first-class card. */
  readonly opEscalateAfterMin: number;
  /** The same cause this many answered cards → an upstream structural cell draft. */
  readonly repeatCauseCells: number;
  /** Loop KPI: drop detected → first «왜?» card within this many minutes (past it = a late ask). */
  readonly firstWhyWithinMin: number;
  /** The why ledger path relative to the state root (no «..»). */
  readonly snapshotLedger: string;
}

const pos = (v: unknown, at: string): number => {
  if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0) throw new Error(`kpi-why policy: invalid ${at}`);
  return v;
};

/** The `why` block of graphs/policies/kpi-why.yaml · a missing / bad value throws (no invented number). */
export function parseKpiWhyPolicy(doc: unknown): KpiWhyPolicy {
  const d = ((doc && typeof doc === 'object' ? (doc as Record<string, unknown>).why : null) ?? null) as Record<string, unknown> | null;
  if (!d || typeof d !== 'object') throw new Error('kpi-why policy: why block missing');
  const ledger = d.snapshot_ledger;
  if (typeof ledger !== 'string' || !ledger.trim() || ledger.includes('..')) throw new Error('kpi-why policy: invalid why.snapshot_ledger');
  return { whyReplyDeadlineMin: pos(d.reply_deadline_min, 'why.reply_deadline_min'),
    opEscalateAfterMin: pos(d.op_escalate_after_min, 'why.op_escalate_after_min'),
    repeatCauseCells: Math.round(pos(d.repeat_cause_cells, 'why.repeat_cause_cells')),
    firstWhyWithinMin: pos(d.first_why_within_min, 'why.first_why_within_min'),
    snapshotLedger: ledger.trim() };
}
export const parseKpiWhyPolicyText = (text: string): KpiWhyPolicy => parseKpiWhyPolicy(parse(text));

/** One row of the why ledger ({stateRoot}/<policy.snapshotLedger>) — the loop's own memory (asked → answered → recovered). */
export interface WhyCardRow {
  readonly key: string;          // kpi-why-card:<incident since>
  readonly incident: string;     // the kpi-drop detectedAt this card belongs to
  readonly to: string;           // the addressee (the stage owner · or the tree's root owner)
  readonly stage: string | null; // the weakest stage name (null = the root owner is asked)
  readonly askedAt: string;
  readonly answeredAt: string | null;
  readonly cause: string | null;
  readonly action?: string | null;
  readonly deadlineAt?: string | null;
  readonly escalatedAt: string | null;
  readonly recoveredAt: string | null;
  readonly upstreamDrafted: string | null; // the cause name when the upstream draft went out
  /** The ask mail's msg-store id (the answer replies to it) · null = the mail port returned nothing. */
  readonly mailId: number | null;
}

export interface WhyAddressee { readonly to: string; readonly stage: string | null }

/** The «왜?» card goes to the weakest KPI stage's owner (the R&R A · liaison-map 한 장); the tree's root owner when every stage meets its want. */
export function whyAddressee(map: LiaisonMap, s: Situation, rootOwner: string): WhyAddressee {
  const w = weakestOwner(map, s);
  return w ? { to: w.owner, stage: w.stage } : { to: rootOwner, stage: null };
}

export interface WhyCardFacts { readonly dropped: readonly DroppedKpi[]; readonly last: TpRow | null; readonly detectedAt: string }

/** The card body (four fixed lines — an LLM cannot drop the ask): which KPI fell · who is asked and why · the answer format · the escalation clock. */
export function whyCardBody(f: WhyCardFacts, policy: KpiWhyPolicy, addr: WhyAddressee): string {
  const kpis = f.dropped.map((d) => `${KPI_LABEL[d.kpi]} ${d.value}/${d.target}h`).join(' · ');
  const bind = f.last?.verdict ? `${f.last.verdict} → ${f.last.lever ?? '?'}` : '병목 ?';
  const q = addr.stage ? `가장 모자란 단계 ${addr.stage}의 주인` : 'KPI 나무 뿌리의 주인';
  return [
    `왜? 카드 — KPI 하락 (${kpis} · ${f.detectedAt.slice(11, 16)}Z 열림)`,
    `${q} ${addr.to} 에게 묻는다 · 묶는 병목 ${bind}`,
    `${policy.whyReplyDeadlineMin}분 안에 한 줄씩 답하라: 원인 = … · 행동 = … · 근거 = <ref>`,
    `답은 이 우편의 스레드에 replyTo 로 — ${policy.opEscalateAfterMin}분 무답이면 OP 일급 카드로 승격된다`,
  ].join('\n');
}

export interface WhyAnswer { readonly cause: string; readonly action: string; readonly ref: string; readonly reason?: string }

const NO_ACTION_PATTERN = /^(?:행동\s*없음|no\s*action|none)$/iu;

/** «원인 = … · 행동 = … · 근거 = <ref>» — the card teaches the one-line «·» form (or one element per line); all three present, else null (a half answer is no answer). «행동 없음» requires a non-empty 사유/reason field. */
export function parseWhyAnswer(body: string): WhyAnswer | null {
  const parts = body.split('\n').flatMap((l) => l.split('·')).map((s) => s.trim().replace(/^[-*][ \t]*/u, '').trim()).filter(Boolean);
  const pick = (name: string): string | null => {
    for (const p of parts) { const m = new RegExp(`^${name}[ \\t]*[:=][ \\t]*(.+)$`, 'u').exec(p); if (m) return m[1]!.trim(); }
    return null;
  };
  const cause = pick('원인'); const action = pick('행동'); const ref = pick('근거');
  if (!cause || !action || !ref) return null;
  const reason = pick('사유') ?? pick('reason');
  if (NO_ACTION_PATTERN.test(action) && !reason) return null;
  return reason ? { cause, action, ref, reason } : { cause, action, ref };
}

/** The OP escalation body — the unanswered «왜?» becomes OP's first-class card (close it by renaming the owner · extending the deadline · promoting the upstream cell). */
export function opEscalationBody(card: WhyCardRow, policy: KpiWhyPolicy): string {
  const stage = card.stage ? ` (${card.stage} 단계)` : '';
  return [
    `왜? 무답 승격 — KPI 하락 사건 ${card.incident}${stage} · 받은 ${card.to} 가 ${policy.opEscalateAfterMin}분 안에 답하지 않았다`,
    'OP 결정으로 닫아라: 주인 교체 · 기한 연장 · 상류 구조 칸 승격 중 하나',
    `근거: kpi-why 원장 ${card.key}`,
  ].join('\n');
}

export interface UpstreamDraft { readonly ready: boolean; readonly body: string }

/** 같은 원인이 repeatCauseCells 회 반복하면 상류 구조 칸 초안 — ready = the threshold is met (confirming the cell is the owner's · 조율자's decision, not the loop's). */
export function upstreamDraft(cause: string, count: number, incidents: readonly string[], policy: KpiWhyPolicy): UpstreamDraft {
  const ready = count >= policy.repeatCauseCells;
  const shown = incidents.slice(-policy.repeatCauseCells).map((i) => i.slice(11, 16)).join(' · ');
  return { ready, body: [
    `상류 구조 칸 초안 — 같은 원인 «${cause}» ${count}회 반복 (kpi-drop ${shown}Z)`,
    '왜? 루프가 같은 원인을 매번 아래에서 닫고 있다 — 단계 주인·조율자가 상류 칸으로 확정하라',
  ].join('\n') };
}

export interface WhyLoopKpis { readonly firstWhyMin: number | null; readonly lateAsks: number; readonly answered: number; readonly asked: number; readonly recovered: number }

/** The loop's three KPIs from the why ledger: drop → first card minutes (⊕ past-first_why_within_min count) · card answer rate · recovery after answer. */
export function whyLoopKpis(cards: readonly WhyCardRow[], policy: KpiWhyPolicy): WhyLoopKpis {
  const first = cards.map((c) => (Date.parse(c.askedAt) - Date.parse(c.incident)) / 60_000).filter((x) => Number.isFinite(x) && x >= 0);
  const answered = cards.filter((c) => c.answeredAt).length;
  return { firstWhyMin: first.length ? Math.round(Math.min(...first)) : null,
    lateAsks: first.filter((x) => x > policy.firstWhyWithinMin).length,
    answered, asked: cards.length,
    recovered: cards.filter((c) => c.recoveredAt).length };
}

/** The loop KPI line (numbers only — «?» when nothing asked yet; never an invented 0). */
export const whyLoopKpiLine = (k: WhyLoopKpis, policy: KpiWhyPolicy): string =>
  `왜? 루프 — 첫 카드 ${k.firstWhyMin === null ? '?' : `${k.firstWhyMin}분`}(≤${policy.firstWhyWithinMin}) · 답 ${k.answered}/${k.asked}${k.asked ? ` · ${Math.round(k.answered / k.asked * 100)}%` : ''} · 답 뒤 회복 ${k.recovered}/${Math.max(k.answered, 1)}${k.lateAsks ? ` · ${policy.firstWhyWithinMin}분+ 지연 ${k.lateAsks}` : ''}`;
