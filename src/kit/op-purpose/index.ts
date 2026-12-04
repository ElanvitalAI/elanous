// kit/op-purpose — OP-PURPOSE-ANCHOR-CONVENE (대표 12-04 15:20 «OP 목적 3가지를 OP 스스로 알게» · 15:49 «KPI 를 OP 가 인지하고 재조정»).
// Pure functions only: the 3-axis block (조직 · KPI · 전달 구조), the readjust contract (one bottleneck stage + its liaison-map owner),
// the turn-end judge (actioned · no-action · missed) and the kpi_drop_actioned_ratio KPI. File I/O lives in live.ts.
//
// S: eln OP's wake input is single-item contracts — the purpose (org · KPI · delivery structure) sat in static docs, never in a turn.
// C: a KPI below want did not oblige the OP turn to act on the bottleneck owner; nothing counted the turns that skipped it.
// Q: how does every OP turn see the three axes now, and how is a drop turned into an owner action (or an explicit reason)?
// A: graphs/policies/op-purpose.yaml values ⊕ these functions — owners come from liaison-map (kit/liaison weakestOwner), targets from
//    situation.json (throughput-targets.yaml), the «왜?» card state from kit/kpi-drop/why (reused, not duplicated).
import { parse } from 'yaml';
import { weakestOwner, weakestStage, type LiaisonMap, type Situation } from '../liaison/index.js';

export const OP_PURPOSE_SCHEMA = 'op-purpose/1';
export const OP_PURPOSE_HEADER = '## OP 3축 지금 값';

export interface OpPurposePolicy {
  readonly seats: readonly string[];
  readonly cacheMaxAgeSec: number;
  readonly window: string;
  readonly decisionWaitMin: number;
  readonly belowRatio: number;
  readonly ledger: string;
  readonly actionFields: readonly string[];
  readonly noActionMarkers: readonly string[];
  readonly minReasonChars: number;
  readonly quietAfterKeptMin: number;
  readonly stalePendingMin: number;
}

const obj = (v: unknown): Record<string, unknown> | null => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : null);
const pos = (v: unknown, at: string): number => {
  if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0) throw new Error(`op-purpose policy: invalid ${at}`);
  return v;
};
const strs = (v: unknown, at: string): string[] => {
  if (!Array.isArray(v) || v.length === 0 || v.some((x) => typeof x !== 'string' || !x.trim())) throw new Error(`op-purpose policy: invalid ${at}`);
  return (v as string[]).map((x) => x.trim());
};

/** graphs/policies/op-purpose.yaml → policy · a missing / bad value throws (no invented number). */
export function parseOpPurposePolicy(doc: unknown): OpPurposePolicy {
  const d = obj(doc);
  if (!d || d.schema !== OP_PURPOSE_SCHEMA) throw new Error('op-purpose policy: schema op-purpose/1 missing');
  const org = obj(d.org); const kpi = obj(d.kpi); const c = obj(d.contract);
  if (!org || !kpi || !c) throw new Error('op-purpose policy: org / kpi / contract block missing');
  const ledger = c.ledger;
  if (typeof ledger !== 'string' || !ledger.trim() || ledger.includes('..')) throw new Error('op-purpose policy: invalid contract.ledger');
  const window = d.window;
  if (typeof window !== 'string' || !/^\d+(?:\.\d+)?[mhd]$/u.test(window.trim())) throw new Error('op-purpose policy: invalid window');
  return {
    seats: strs(d.seats, 'seats').map((s) => s.toUpperCase()),
    cacheMaxAgeSec: pos(d.cache_max_age_sec, 'cache_max_age_sec'),
    window: window.trim(),
    decisionWaitMin: pos(org.decision_wait_min, 'org.decision_wait_min'),
    belowRatio: pos(kpi.below_ratio, 'kpi.below_ratio'),
    ledger: ledger.trim(),
    actionFields: strs(c.action_fields, 'contract.action_fields'),
    noActionMarkers: strs(c.no_action_markers, 'contract.no_action_markers'),
    minReasonChars: Math.round(pos(c.min_reason_chars, 'contract.min_reason_chars')),
    quietAfterKeptMin: pos(c.quiet_after_kept_min, 'contract.quiet_after_kept_min'),
    stalePendingMin: pos(c.stale_pending_min, 'contract.stale_pending_min'),
  };
}
export const parseOpPurposePolicyText = (text: string): OpPurposePolicy => parseOpPurposePolicy(parse(text));

// ── facts ─────────────────────────────────────────────────────────────────────────────────────

/** The «왜?» card of the open KPI drop (kit/kpi-drop/why ledger) — shown, never re-asked here. */
export interface WhyCardState { readonly to: string; readonly stage: string | null; readonly askedAt: string; readonly answeredAt: string | null; readonly escalatedAt: string | null }

/** Every number the block prints · null = not read (prints «?», never an invented 0). */
export interface OpPurposeFacts {
  readonly at: string;
  readonly org: {
    readonly unownedCells: number | null;
    /** open ✋ past the receiver's liaison-map sla_min · byOwner sorted by count. */
    readonly handsOverSla: { readonly total: number; readonly byOwner: ReadonlyArray<readonly [string, number]> } | null;
    /** open decisions older than org.decision_wait_min · byOwner = who raised it (sorted by count). */
    readonly decisionsWaiting: { readonly total: number; readonly oldestMin: number | null; readonly byOwner: ReadonlyArray<readonly [string, number]> } | null;
  };
  readonly situation: Situation | null;
  readonly why: WhyCardState | null;
  readonly delivery: { readonly opInboundPerH: number | null; readonly cosSharePct: number | null; readonly opInbound: number | null };
}

export interface KpiDrop { readonly kpi: 'lands' | 'greens'; readonly label: string; readonly value: number; readonly target: number }

/** Root KPIs (착지 · 초록) below target × below_ratio · [] = none below (or unread). */
export function kpiDrops(s: Situation | null, policy: OpPurposePolicy): KpiDrop[] {
  if (!s || !s.targets) return [];
  const out: KpiDrop[] = [];
  if (typeof s.landsPerH === 'number' && s.landsPerH < s.targets.lands_per_hour * policy.belowRatio) out.push({ kpi: 'lands', label: '착지', value: s.landsPerH, target: s.targets.lands_per_hour });
  if (typeof s.greensPerH === 'number' && s.greensPerH < s.targets.greens_per_hour * policy.belowRatio) out.push({ kpi: 'greens', label: '초록', value: s.greensPerH, target: s.targets.greens_per_hour });
  return out;
}

export interface Bottleneck { readonly stage: string; readonly owner: string; readonly detail: string }

/** ONE bottleneck stage + its liaison-map owner: the weakest measured stage (kit/liaison) · or, when every measured stage meets its want,
 *  the dropped root KPI's own stage (착지 → lands_per_hour · 판정 → greens_per_hour) · null = no drop / no map. */
export function bottleneckOf(map: LiaisonMap | null, s: Situation | null, drops: readonly KpiDrop[]): Bottleneck | null {
  if (!map || !s || drops.length === 0) return null;
  const w = weakestOwner(map, s);
  if (w) {
    const ws = weakestStage(map, s);
    const detail = ws && ws.stage.stage === w.stage ? `${ws.stage.kpi} ${ws.value} (기준 ${ws.want})` : w.stage === '리뷰' ? `리뷰 대기 ${s.reviewWaiting ?? '?'} > 슬롯 ${s.reviewSlots ?? '?'}` : '';
    return { stage: w.stage, owner: w.owner, detail };
  }
  const kpiName = drops[0]!.kpi === 'lands' ? 'lands_per_hour' : 'greens_per_hour';
  const st = map.kpiTree.stages.find((x) => x.kpi === kpiName);
  return st ? { stage: st.stage, owner: st.owner, detail: `${kpiName} ${drops[0]!.value} (기준 ≥ ${drops[0]!.target})` } : null;
}

// ── readjust ledger rows ──────────────────────────────────────────────────────────────────────

export type ReadjustOutcome = 'pending' | 'actioned' | 'no-action' | 'missed' | 'unjudged';

export interface ReadjustRow {
  readonly id: string;              // <at>:<session>
  readonly at: string;              // when the turn's block demanded it
  readonly seat: string;
  readonly session: string | null;
  readonly stage: string;
  readonly owner: string;
  readonly drops: string;           // «착지 5/20 · 초록 7/10»
  readonly outcome: ReadjustOutcome;
  readonly judgedAt: string | null;
  readonly reason: string | null;   // no-action reason · or the missed note
  readonly ref: string | null;      // the action mail id (msg:<id>)
}

export const readjustKey = (r: Pick<ReadjustRow, 'stage' | 'owner'>): string => `${r.stage}→${r.owner}`;
const kept = (o: ReadjustOutcome): boolean => o === 'actioned' || o === 'no-action';
const dropsText = (drops: readonly KpiDrop[]): string => drops.map((d) => `${d.label} ${d.value}/${d.target}`).join(' · ');

export interface DemandDecision {
  /** the new pending row to append (null = no drop · or the same stage→owner was kept within quiet_after_kept_min). */
  readonly demand: ReadjustRow | null;
  /** the kept row that silences the demand (shown as «조치됨»). */
  readonly quietBy: ReadjustRow | null;
  /** the newest missed row of this seat since the last kept row (shown as «직전 누락»). */
  readonly lastMiss: ReadjustRow | null;
}

/** The readjust contract for this turn: a drop + a bottleneck → a pending row, unless the same stage→owner was kept recently. */
export function decideDemand(input: { facts: OpPurposeFacts; map: LiaisonMap | null; policy: OpPurposePolicy; rows: readonly ReadjustRow[]; seat: string; session: string | null; now: Date }): DemandDecision {
  const { policy, rows, seat, now } = input;
  const mine = rows.filter((r) => r.seat === seat);
  const lastKeptIdx = mine.map((r) => kept(r.outcome)).lastIndexOf(true);
  const lastMiss = [...mine.slice(lastKeptIdx + 1)].reverse().find((r) => r.outcome === 'missed') ?? null;
  const drops = kpiDrops(input.facts.situation, policy);
  const b = bottleneckOf(input.map, input.facts.situation, drops);
  if (!b) return { demand: null, quietBy: null, lastMiss };
  const key = readjustKey(b);
  const quietBy = [...mine].reverse().find((r) => kept(r.outcome) && readjustKey(r) === key && r.judgedAt
    && now.getTime() - Date.parse(r.judgedAt) < policy.quietAfterKeptMin * 60_000) ?? null;
  if (quietBy) return { demand: null, quietBy, lastMiss };
  return { demand: { id: `${now.toISOString()}:${input.session ?? '-'}`, at: now.toISOString(), seat, session: input.session, stage: b.stage, owner: b.owner,
    drops: dropsText(drops), outcome: 'pending', judgedAt: null, reason: null, ref: null }, quietBy: null, lastMiss };
}

// ── the block ─────────────────────────────────────────────────────────────────────────────────

const q = (x: number | null | undefined): string => (x === null || x === undefined || !Number.isFinite(x) ? '?' : String(x));
const top = (rows: ReadonlyArray<readonly [string, number]>, n = 3): string => rows.slice(0, n).map(([k, v]) => `${k} ${v}`).join(' · ');
const hhmm = (iso: string): string => iso.slice(11, 16);
const minsSince = (iso: string, now: Date): number => Math.max(0, Math.round((now.getTime() - Date.parse(iso)) / 60_000));

/** The action template the contract line teaches (fields from the policy · owner from liaison-map). */
export function actionTemplate(owner: string, policy: OpPurposePolicy): string {
  return `eln msg post --from OP --to ${owner} --kind request --body '${policy.actionFields.map((f) => `${f}=…`).join(' · ')}'`;
}

/** Pure: the 3-axis block (first volatile block of every OP turn). */
export function renderOpPurposeBlock(input: { facts: OpPurposeFacts; map: LiaisonMap | null; policy: OpPurposePolicy; decision: DemandDecision; now: Date }): string {
  const { facts: f, policy, decision, now } = input;
  const s = f.situation;
  const lines: string[] = [`${OP_PURPOSE_HEADER} (OP-PURPOSE · 조직·KPI·전달 구조가 낱건보다 먼저 · 사실 ${hhmm(f.at)}Z · ${Math.round(policy.cacheMaxAgeSec / 60)}분 캐시)`];
  // 조직
  const o = f.org;
  const hands = o.handsOverSla ? `${o.handsOverSla.total}${o.handsOverSla.byOwner.length ? ` (${top(o.handsOverSla.byOwner)})` : ''}` : '?';
  const dec = o.decisionsWaiting ? `${o.decisionsWaiting.total}${o.decisionsWaiting.total ? ` (가장 오래 ${q(o.decisionsWaiting.oldestMin)}분${o.decisionsWaiting.byOwner.length ? ` · ${top(o.decisionsWaiting.byOwner)}` : ''})` : ''}` : '?';
  lines.push(`- 조직: 주인 없는 칸 ${q(o.unownedCells)} · SLA 넘긴 ✋ ${hands} · 결정 대기(${policy.decisionWaitMin}분+) ${dec}`);
  // KPI
  const drops = kpiDrops(s, policy);
  const mark = (k: 'lands' | 'greens') => (drops.some((d) => d.kpi === k) ? ' ↓' : '');
  const kpiHead = s ? `착지 ${q(s.landsPerH)}/${s.targets.lands_per_hour}h${mark('lands')} · 초록 ${q(s.greensPerH)}/${s.targets.greens_per_hour}h${mark('greens')}` : '착지 ?/?h · 초록 ?/?h (situation.json 못 읽음)';
  const b = bottleneckOf(input.map, s, drops);
  const ws = input.map && s ? weakestOwner(input.map, s) : null;
  const stagePart = b ? ` · 병목 단계 = ${b.stage} → 주인 ${b.owner}${b.detail ? ` (${b.detail})` : ''}`
    : ws ? ` · 가장 모자란 단계 = ${ws.stage} → 주인 ${ws.owner}` : s ? ' · 가장 모자란 단계 = 없음' : '';
  const why = f.why ? ` · 왜? 카드 → ${f.why.to}${f.why.answeredAt ? ` 답함 ${hhmm(f.why.answeredAt)}Z` : f.why.escalatedAt ? ` 무답 → OP 승격 ${hhmm(f.why.escalatedAt)}Z` : ` 답 대기 ${minsSince(f.why.askedAt, now)}분`}` : '';
  lines.push(`- KPI: ${kpiHead}${stagePart}${why}`);
  // 전달 구조
  const d = f.delivery;
  lines.push(`- 전달 구조: OP 수신 ${q(d.opInboundPerH)}/h (${policy.window} ${q(d.opInbound)}통) · COS 경유 ${d.cosSharePct === null ? '?' : `${d.cosSharePct}%`} · 미답 결정 ${o.decisionsWaiting ? o.decisionsWaiting.total : '?'}`);
  // 재조정 계약
  if (decision.demand) {
    const dm = decision.demand;
    const whyNote = f.why && f.why.to === dm.owner && !f.why.answeredAt ? ` (왜? 카드가 이미 ${dm.owner} 에게 가 있다 — 새 우편은 기한·주인 교체·행동 지시로)` : '';
    lines.push(`- ⚖ 재조정 계약: ${dm.drops} 이 기준 밑 — 이 턴은 둘 중 하나로 끝낸다: ① 병목 주인 ${dm.owner}(${dm.stage})에게 소집·배정 우편 \`${actionTemplate(dm.owner, policy)}\`${whyNote} ② 답 마지막 줄 «${policy.noActionMarkers[0]} <이유>». 둘 다 없으면 누락으로 집계된다(eln fed kpi · kpi_drop_actioned_ratio).`);
  } else if (decision.quietBy) {
    const k = decision.quietBy;
    lines.push(`- ⚖ 재조정: ${readjustKey(k)} ${k.outcome === 'actioned' ? `조치됨 ${hhmm(k.judgedAt ?? k.at)}Z${k.ref ? ` (${k.ref})` : ''}` : `조치 없음 ${hhmm(k.judgedAt ?? k.at)}Z — ${k.reason ?? ''}`} · ${policy.quietAfterKeptMin}분 안 재요구 없음 — 낱건은 주인에게 넘긴다`);
  } else lines.push('- ⚖ 재조정: KPI 기준 충족 — 낱건은 주인에게 넘기고 조직·전달 구조를 본다');
  if (decision.lastMiss) {
    const m = decision.lastMiss;
    lines.push(`- ⚠ 직전 누락: ${hhmm(m.at)}Z ${readjustKey(m)} (${m.drops}) — 조치도 «${policy.noActionMarkers[0]}» 도 없이 끝났다 · 이번 턴에 닫아라`);
  }
  return lines.join('\n');
}

// ── turn-end judge ───────────────────────────────────────────────────────────────────────────

export interface OutMail { readonly id: number; readonly to: string; readonly body: string; readonly at: string }

/** Every action field present as «이름 = 값» / «이름: 값» (value non-empty). */
export function hasActionFields(body: string, policy: OpPurposePolicy): boolean {
  return policy.actionFields.every((f) => new RegExp(`(^|[\\s·|,;(])${f.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')}[ \\t]*[:=][ \\t]*[^\\s·|,;]`, 'u').test(body));
}

/** «조치 없음: <이유>» — the marker followed by a reason of at least min_reason_chars · null = no marker. */
export function noActionReason(reply: string, policy: OpPurposePolicy): string | null {
  const lower = reply.toLowerCase();
  for (const m of policy.noActionMarkers) {
    const i = lower.lastIndexOf(m.toLowerCase());
    if (i < 0) continue;
    const reason = reply.slice(i + m.length).split('\n')[0]!.trim();
    if (reason.length >= policy.minReasonChars) return reason;
  }
  return null;
}

/** One pending row → its outcome: an OP mail to the owner after the demand carrying every action field = actioned · the no-action
 *  marker with a reason = no-action · else missed (the flag). */
export function judgeReadjust(row: ReadjustRow, reply: string, mails: readonly OutMail[], policy: OpPurposePolicy, now: Date): ReadjustRow {
  const at = Date.parse(row.at);
  const hit = mails.find((m) => m.to.toUpperCase() === row.owner.toUpperCase() && Date.parse(m.at) >= at - 1_000 && hasActionFields(m.body, policy));
  if (hit) return { ...row, outcome: 'actioned', judgedAt: now.toISOString(), ref: `msg:${hit.id}`, reason: null };
  const reason = noActionReason(reply, policy);
  if (reason) return { ...row, outcome: 'no-action', judgedAt: now.toISOString(), reason, ref: null };
  return { ...row, outcome: 'missed', judgedAt: now.toISOString(), reason: `${row.owner} 조치 우편(${policy.actionFields.join('·')})도 «${policy.noActionMarkers[0]}» 도 없음`, ref: null };
}

/** Pending rows older than stale_pending_min (the turn never ended / was never judged) → unjudged. */
export function expireStale(rows: readonly ReadjustRow[], policy: OpPurposePolicy, now: Date): ReadjustRow[] {
  return rows.map((r) => (r.outcome === 'pending' && now.getTime() - Date.parse(r.at) > policy.stalePendingMin * 60_000
    ? { ...r, outcome: 'unjudged' as const, judgedAt: now.toISOString(), reason: 'turn never judged' } : r));
}

// ── KPI ──────────────────────────────────────────────────────────────────────────────────────

export interface ReadjustKpi {
  readonly demanded: number; readonly actioned: number; readonly noAction: number; readonly missed: number; readonly unjudged: number; readonly pending: number;
  /** kpi_drop_actioned_ratio = (actioned + no-action) ÷ (actioned + no-action + missed) · null = nothing judged. */
  readonly ratio: number | null;
  readonly lastMiss: { readonly at: string; readonly stage: string; readonly owner: string } | null;
}

export function readjustKpi(rows: readonly ReadjustRow[], start: Date, end: Date): ReadjustKpi {
  const inWin = rows.filter((r) => { const t = Date.parse(r.at); return t >= start.getTime() && t < end.getTime(); });
  const c = (o: ReadjustOutcome) => inWin.filter((r) => r.outcome === o).length;
  const actioned = c('actioned'); const noAction = c('no-action'); const missed = c('missed');
  const judged = actioned + noAction + missed;
  const miss = [...inWin].reverse().find((r) => r.outcome === 'missed');
  return { demanded: inWin.length, actioned, noAction, missed, unjudged: c('unjudged'), pending: c('pending'),
    ratio: judged ? Math.round(((actioned + noAction) / judged) * 100) / 100 : null,
    lastMiss: miss ? { at: miss.at, stage: miss.stage, owner: miss.owner } : null };
}

/** The fed kpi line (numbers only · «n/a» when nothing judged). */
export function readjustKpiLine(k: ReadjustKpi): string {
  const ratio = k.ratio === null ? 'n/a' : `${Math.round(k.ratio * 100)}%`;
  return `OP readjust (kpi_drop_actioned_ratio): ${ratio} (${k.actioned + k.noAction}/${k.actioned + k.noAction + k.missed}) · actioned ${k.actioned} · no-action ${k.noAction} · missed ${k.missed}${k.unjudged ? ` · unjudged ${k.unjudged}` : ''}${k.pending ? ` · pending ${k.pending}` : ''}${k.lastMiss ? ` — last miss ${hhmm(k.lastMiss.at)}Z ${k.lastMiss.stage}→${k.lastMiss.owner}` : ''}`;
}
