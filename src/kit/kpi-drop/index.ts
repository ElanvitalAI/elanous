// kit/kpi-drop — OP-TURN-KPI-FIRST (대표 12-02 21:4x «조직 개편·KPI 설정·메시지 교환 구조 셋만 잘해도 성과» · «그 구조를 뒷받침하는
// 실제 턴 구조·라우팅·프롬프트 장치도») — the KPI-tree root (착지/h · 초록/h) as an OP first-class event, the bulletin's first line
// and the pulse turn's first line, all from the same ledger rows.
//
// S: 12-02 저녁 — 착지 5~8/h (목표 20) · land 슬롯 17→3 · ratchet-preflight 거절 108(24h) 이 두 시간 이어지는 동안 eln OP 는 그것을
//    상황으로 잡지 못했다. 공보(BULLETIN-NOW.md) 첫 줄은 «착지 +3 · 유휴 32» 숫자였고, OP 턴은 HAND-34 집계 창 찾기 같은 작은 일에 갔다.
//    펄스는 고정 60분마다 깨웠고, 그 턴의 첫 줄은 처리량 진단이 아니라 할 일 장부였다.
// C: 처리량 판정(throughput controller)은 매 맥박 묶는 병목·손잡이·주인을 이미 쟀다 — 그 숫자가 OP 의 첫 줄·사건이 되지 않았을 뿐.
//    LLM 이 빼먹을 수 없게 코드가 채워야 하고(고정값 0 · 목표 = throughput-targets.yaml), 새 감독(에이전트별 TS)이 아니라 기존 kit
//    (incident · liaison) 위의 순수 함수여야 한다.
// Q: KPI 하락을 OP 가 «먼저» 다루게 하려면 무엇을 코드로 고정하나?
// A: 이 kit 의 순수 함수 넷 — 읽는 곳은 kit/kpi-drop/live.ts 하나:
//    ① kpiDropVerdict — 처리량 원장 끝 N 행(정책 consecutive)이 모두 목표 × below_ratio 밑이면 열림 · 회복하면 닫힘
//    ② dropDetail — 사건 본문: 떨어진 KPI · 묶는 병목·손잡이·주인 · 원인 후보(land 거절 분포 상위 · 슬롯 · 유휴 손)
//    ③ kpiHeadLine — 공보 첫 줄(착지/h·초록/h 현재값·직전 대비·가장 큰 하락 원인 1개·주인) · 측정 실패는 «?»
//    ④ pulseHeadLines — 펄스 턴 첫 줄(같은 숫자 · 묶는 병목 · 손잡이 · 주인) ⊕ 기계 손잡이면 «주인 깨우기 제안» 한 줄
//
// 세 얼굴: 관측 = 사건 원장(cases/incident.jsonl · key kpi-drop) ⊕ 공보 첫 줄 ⊕ 펄스 첫 줄 / 판단 근거 = throughput-targets.yaml
//          drop · 처리량 원장 행 / 수복과 인계 = 사건 주인 OP(liaison-map events.kpi-drop) · 사다리 시계 · 회복 = 자동 해소.
import { parse } from 'yaml';

export const KPI_DROP_KEY = 'kpi-drop';

export interface KpiDropPolicy {
  /** A KPI is «down» when its value < target × belowRatio. */
  readonly belowRatio: number;
  /** This many consecutive measured rows down → the incident opens. */
  readonly consecutive: number;
  readonly severity: string;
  /** Ledger priority stamped on the incident mail (≥ 1 = the OP first-class `incident` lane · steward wake-now p0). */
  readonly mailPriority: number;
  /** How many land refusal classes the detail names. */
  readonly causeTop: number;
  /** The refusal window the cause candidates read (minutes). */
  readonly causeWindowMin: number;
}

const pos = (v: unknown, at: string): number => {
  if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0) throw new Error(`throughput-targets policy: invalid ${at}`);
  return v;
};

/** The `drop` block of graphs/policies/throughput-targets.yaml · a missing / bad value throws (no invented threshold). */
export function parseKpiDropPolicy(doc: unknown): KpiDropPolicy {
  const d = ((doc && typeof doc === 'object' ? (doc as Record<string, unknown>).drop : null) ?? null) as Record<string, unknown> | null;
  if (!d || typeof d !== 'object') throw new Error('throughput-targets policy: drop block missing');
  const ratio = pos(d.below_ratio, 'drop.below_ratio');
  if (ratio >= 1) throw new Error('throughput-targets policy: drop.below_ratio must be < 1');
  if (typeof d.severity !== 'string' || !d.severity.trim()) throw new Error('throughput-targets policy: invalid drop.severity');
  return { belowRatio: ratio, consecutive: Math.round(pos(d.consecutive, 'drop.consecutive')), severity: d.severity.trim(),
    mailPriority: pos(d.mail_priority, 'drop.mail_priority'), causeTop: Math.round(pos(d.cause_top, 'drop.cause_top')),
    causeWindowMin: pos(d.cause_window_min, 'drop.cause_window_min') };
}

export const parseKpiDropPolicyText = (text: string): KpiDropPolicy => parseKpiDropPolicy(parse(text));

/** One throughput-controller.jsonl row (the fields this kit reads). */
export interface TpRow {
  readonly at: string;
  readonly lands: number | null;
  readonly greens: number | null;
  readonly verdict?: string;
  readonly lever?: string;
  readonly actor?: string;
  readonly owner?: string;
  readonly signal?: string;
}

export interface Targets { readonly landsPerH: number; readonly greensPerH: number }

export type KpiName = 'lands' | 'greens';
export const KPI_LABEL: Readonly<Record<KpiName, string>> = { lands: '착지', greens: '초록' };

export interface DroppedKpi { readonly kpi: KpiName; readonly value: number; readonly target: number; readonly line: number }
export interface KpiDropVerdict {
  /** true = every one of the last `consecutive` measured rows is down on at least one KPI (the same KPI each time). */
  readonly open: boolean;
  readonly dropped: readonly DroppedKpi[];
  /** The newest row the verdict read (its binding constraint · lever · owner name the cause). */
  readonly last: TpRow | null;
  /** Rows read (measured, newest last). */
  readonly rows: number;
}

const valueOf = (r: TpRow, k: KpiName): number | null => {
  const v = k === 'lands' ? r.lands : r.greens;
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
};
const targetOf = (t: Targets, k: KpiName): number => (k === 'lands' ? t.landsPerH : t.greensPerH);

/**
 * Pure: is the KPI-tree root down? A KPI is down on a row when its value < target × belowRatio; the incident is open when
 * the SAME KPI is down on each of the last `consecutive` rows where it was measured (an unmeasured row neither opens nor
 * closes — it is skipped). Not enough measured rows = not open (never invented).
 */
export function kpiDropVerdict(rows: readonly TpRow[], targets: Targets, policy: KpiDropPolicy): KpiDropVerdict {
  const dropped: DroppedKpi[] = [];
  for (const k of ['lands', 'greens'] as const) {
    const measured = rows.filter((r) => valueOf(r, k) !== null);
    const tail = measured.slice(-policy.consecutive);
    if (tail.length < policy.consecutive) continue;
    const line = targetOf(targets, k) * policy.belowRatio;
    if (tail.every((r) => valueOf(r, k)! < line)) dropped.push({ kpi: k, value: valueOf(tail[tail.length - 1]!, k)!, target: targetOf(targets, k), line });
  }
  const last = rows.length ? rows[rows.length - 1]! : null;
  return { open: dropped.length > 0, dropped, last, rows: rows.length };
}

/** Land refusal classes, most first (ties by name) — the «land graph 거절 분포 상위». */
export function refusalTop(refusals: readonly { readonly cls: string }[], n: number): { cls: string; count: number }[] {
  const by = new Map<string, number>();
  for (const r of refusals) if (r.cls) by.set(r.cls, (by.get(r.cls) ?? 0) + 1);
  return [...by].map(([cls, count]) => ({ cls, count })).sort((a, b) => b.count - a.count || a.cls.localeCompare(b.cls)).slice(0, n);
}

export interface CauseFacts {
  readonly refusals: readonly { readonly cls: string }[] | null;
  readonly slots: number | null;
  readonly idleHands: number | null;
  readonly windowMin: number;
}

/** «거절 ratchet-preflight 41·merge-conflict 9 (2h) · 슬롯 3 · 유휴 손 32» — the cause candidates (unmeasured = «?»). */
export function causeLine(f: CauseFacts, top: number): string {
  const ref = f.refusals === null ? '거절 ?' : (() => {
    const t = refusalTop(f.refusals, top);
    return t.length ? `거절 ${t.map((x) => `${x.cls} ${x.count}`).join('·')} (${Math.round(f.windowMin / 60 * 10) / 10}h)` : `거절 0 (${Math.round(f.windowMin / 60 * 10) / 10}h)`;
  })();
  return `${ref} · 슬롯 ${f.slots ?? '?'} · 유휴 손 ${f.idleHands ?? '?'}`;
}

/** The incident detail (≤ 400 chars kept by the kit): which KPI fell · the binding constraint → lever (owner) · cause candidates. */
export function dropDetail(v: KpiDropVerdict, policy: KpiDropPolicy, cause: CauseFacts): string {
  const kpis = v.dropped.map((d) => `${KPI_LABEL[d.kpi]} ${d.value}/${d.target}h (기준 ${Math.round(d.line * 10) / 10} 밑 ${policy.consecutive}회 연속)`).join(' · ');
  const bind = v.last?.verdict ? `묶는 병목 ${v.last.verdict} → ${v.last.lever ?? '?'} (주인 ${v.last.owner ?? '?'})` : '묶는 병목 ?';
  return `KPI 하락 — ${kpis} · ${bind} · 원인 후보: ${causeLine(cause, policy.causeTop)}`;
}

const n = (x: number | null | undefined): string => (x === null || x === undefined ? '?' : String(x));
const trend = (cur: number | null, prev: number | null): string => {
  if (cur === null || prev === null) return '';
  const d = cur - prev;
  return d === 0 ? ' (→)' : d > 0 ? ` (▲${d})` : ` (▼${-d})`;
};

/**
 * Pure: the bulletin's fixed first line — KPI-tree root values · trend vs the previous row · the ONE largest cause (the binding
 * constraint) · its owner. The judgement lines below stay OP's; this one the graph writes (an LLM cannot drop it).
 */
export function kpiHeadLine(rows: readonly TpRow[], targets: Targets | null, incidentOpen: boolean): string {
  const cur = rows.length ? rows[rows.length - 1]! : null;
  const prev = rows.length > 1 ? rows[rows.length - 2]! : null;
  const t = (k: KpiName) => (targets ? String(targetOf(targets, k)) : '?');
  const v = (r: TpRow | null, k: KpiName) => (r ? valueOf(r, k) : null);
  const cause = cur?.verdict ? `${cur.verdict}${cur.signal ? ` — ${cur.signal.slice(0, 120)}` : ''}` : '?';
  return `KPI 착지 ${n(v(cur, 'lands'))}/${t('lands')}h${trend(v(cur, 'lands'), v(prev, 'lands'))} · 초록 ${n(v(cur, 'greens'))}/${t('greens')}h${trend(v(cur, 'greens'), v(prev, 'greens'))}`
    + ` · 가장 큰 하락 원인 ${cause} · 주인 ${cur?.owner ?? '?'}${incidentOpen ? ' · ⚠ KPI 하락 사건 열림(주인 OP)' : ''}`;
}

/**
 * Pure: the pulse turn's first lines — the throughput verdict (lands · greens vs target · binding constraint · lever · owner) and,
 * when the lever is the machine's, one line that tells OP not to do it by hand: wake its owner (the recipe / landing-repair loop).
 */
export function pulseHeadLines(v: { lands: number | null; greens: number | null; targets: Targets; binding: string; lever: string; actor: string; owner: string; wake: string | null },
  incidentOpen: boolean): string[] {
  const head = `[pulse 첫 줄] 착지 ${n(v.lands)}/${v.targets.landsPerH} · 초록 ${n(v.greens)}/${v.targets.greensPerH} · 묶는 병목 ${v.binding} · 손잡이 ${v.lever} (${v.actor === 'machine' ? '기계' : 'OP'}) · 주인 ${v.owner}${incidentOpen ? ' · ⚠ KPI 하락 사건 열림 — 이 턴은 이것부터' : ''}`;
  if (v.actor !== 'machine' || v.binding === 'on-target') return [head];
  return [head, `기계 손잡이 ${v.lever} — OP 가 손으로 하지 않는다. 기계 카드가 안 움직이면 주인 깨우기: eln msg post --from OP --to ${v.wake ?? '?'} --kind request --body '${v.lever} 처리 — ${v.binding}'`];
}

/** Hand questions folded at OP's turn start: one delegation line (never answered by OP itself). */
export function delegationLine(ids: readonly number[], to: string): string {
  const shown = ids.slice(0, 8).map((id) => `#${id}`).join(' ');
  return `손 질문 ${ids.length}통 → 위임 ${to} (OP 가 직접 답하지 않는다 · 주인 = cos-door signal_owner_batch): ${shown}${ids.length > 8 ? ` (+${ids.length - 8})` : ''} — eln msg post --from OP --to ${to} --kind request --body '손 질문 위임: ${shown}'`;
}
