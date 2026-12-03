// kit/fed-cadence — 연방 1시간 케이던스 준수 측정 (FED-CADENCE-1H-COMPLIANCE · 대표 «문제는 빈도가 아니라 준수»).
//
// S: 조율자 30분 카드·COS 취합·OP 공보 규칙이 OPS-RULES.md 글로만 있다 — 누가 언제 빠졌는지 세는 곳이 없다.
// C: 주기를 1시간으로 줄여도 준수를 재지 않으면 같은 누락이 반복된다.
// A: graphs/policies/fed-cadence.yaml ⊕ 이 순수 함수 — 우편 원장 행을 정시 창으로 나눠 조율자 도착률·4줄 형식·COS 취합·OP 공보·
//    OP 수신/h 를 세고, 누락 경보 줄과 COS «왜?» 카드 줄을 낸다. 계량기는 읽기 전용(우편 발송·운영 변경 없음) — 단계 키 없음
//    (NO-SHADOW-STAGE · 시뮬 엣지 장면 시험으로 증명, 래칫: 새 내장 그림자 단계 금지).
// 세 얼굴: 관측 = `eln federation cadence` 표 ⊕ fed-board 한 줄 / 판단 근거 = 정책 YAML ⊕ 원장 구조 필드(sender·recipient·kind·created_at·refs)
//   / 수복과 인계 = 누락 경보 → COS «왜?» 카드(조율자에게 묻는 줄).
import { readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { parse } from 'yaml';

export const FED_CADENCE_FILE = resolve(import.meta.dir, '../../../graphs/policies/fed-cadence.yaml');

export interface FedCadencePolicy {
  readonly windowMs: number;
  readonly reportEarlyMs: number; readonly reportDueMs: number; readonly cosDueMs: number; readonly opDueMs: number;
  readonly coordinators: readonly string[];
  readonly report: { readonly to: string; readonly kinds: ReadonlySet<string>; readonly lines: readonly string[]; readonly decisionMax: number };
  readonly cos: { readonly seat: string; readonly to: string; readonly kinds: ReadonlySet<string> };
  readonly op: { readonly seat: string; readonly bulletinKinds: ReadonlySet<string> };
  readonly urgentTokens: readonly string[];
  readonly targets: { readonly arrivalRateMin: number; readonly opInboundPerHourMax: number; readonly bulletinsPerDay: number };
}

const SEAT = /^[A-Z][A-Z0-9_-]{0,63}$/u;
const up = (v: unknown): string => (typeof v === 'string' ? v.trim().toUpperCase() : '');
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {});
const strs = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x.trim() !== '').map(x => x.trim()) : []);
const min = (v: unknown, max: number): number => (typeof v === 'number' && v >= 0 && v <= max ? v : NaN);

/** Parse the table · errors returned · policy null on any error. Pure. */
export function parseFedCadence(text: string): { policy: FedCadencePolicy | null; errors: string[] } {
  const errors: string[] = [];
  let y: Record<string, unknown>;
  try { y = obj(parse(text)); } catch (e) { return { policy: null, errors: [`yaml: ${e instanceof Error ? e.message : String(e)}`] }; }
  if (y.version !== 1) errors.push('version: 1 required');
  const windowMin = min(y.window_min, 24 * 60);
  if (!(windowMin > 0)) errors.push('window_min: a positive number of minutes');
  const s = obj(y.schedule);
  const early = min(s.report_early_min, windowMin); const due = min(s.report_due_min, windowMin);
  const cosDue = min(s.cos_due_min, windowMin); const opDue = min(s.op_due_min, windowMin);
  if ([early, due, cosDue, opDue].some(Number.isNaN)) errors.push('schedule: report_early_min · report_due_min · cos_due_min · op_due_min within window_min');
  else if (!(due <= cosDue && cosDue <= opDue)) errors.push('schedule: report_due_min ≤ cos_due_min ≤ op_due_min (보고 → COS → OP 순서)');
  const coordinators = strs(y.coordinators).map(up);
  if (!coordinators.length || coordinators.some(c => !SEAT.test(c))) errors.push('coordinators: seat addresses');
  const r = obj(y.report); const c = obj(y.cos); const o = obj(y.op);
  const reportTo = up(r.to); const cosSeat = up(c.seat); const cosTo = up(c.to); const opSeat = up(o.seat);
  if (![reportTo, cosSeat, cosTo, opSeat].every(x => SEAT.test(x))) errors.push('report.to · cos.seat · cos.to · op.seat: seat addresses');
  const lines = strs(r.lines);
  if (lines.length < 1) errors.push('report.lines: the line heads of the card');
  const decisionMax = typeof r.decision_max === 'number' && Number.isInteger(r.decision_max) && r.decision_max >= 0 ? r.decision_max : NaN;
  if (Number.isNaN(decisionMax)) errors.push('report.decision_max: an integer ≥ 0');
  const t = obj(y.targets);
  const arrival = typeof t.arrival_rate_min === 'number' && t.arrival_rate_min > 0 && t.arrival_rate_min <= 1 ? t.arrival_rate_min : NaN;
  const inbound = typeof t.op_inbound_per_hour_max === 'number' && t.op_inbound_per_hour_max >= 0 ? t.op_inbound_per_hour_max : NaN;
  const perDay = typeof t.bulletins_per_day === 'number' && t.bulletins_per_day > 0 ? t.bulletins_per_day : NaN;
  if ([arrival, inbound, perDay].some(Number.isNaN)) errors.push('targets: arrival_rate_min (0,1] · op_inbound_per_hour_max ≥ 0 · bulletins_per_day > 0');
  if (errors.length) return { policy: null, errors };
  const lower = (v: unknown) => new Set(strs(v).map(x => x.toLowerCase()));
  return { policy: {
    windowMs: windowMin * 60_000,
    reportEarlyMs: early * 60_000, reportDueMs: due * 60_000, cosDueMs: cosDue * 60_000, opDueMs: opDue * 60_000,
    coordinators,
    report: { to: reportTo, kinds: lower(r.kinds), lines, decisionMax },
    cos: { seat: cosSeat, to: cosTo, kinds: lower(c.kinds) },
    op: { seat: opSeat, bulletinKinds: lower(o.bulletin_kinds) },
    urgentTokens: strs(y.urgent_tokens).map(x => x.toUpperCase()),
    targets: { arrivalRateMin: arrival, opInboundPerHourMax: inbound, bulletinsPerDay: perDay },
  }, errors };
}

let cache: { key: string; policy: FedCadencePolicy | null } | null = null;
/** The shipped table (mtime cache) · null = missing / refused. Never throws. */
export function readFedCadence(file = FED_CADENCE_FILE): FedCadencePolicy | null {
  try {
    const key = `${file}@${statSync(file).mtimeMs}`;
    if (cache?.key === key) return cache.policy;
    const policy = parseFedCadence(readFileSync(file, 'utf8')).policy;
    cache = { key, policy };
    return policy;
  } catch { return null; }
}

/** One ledger row — structured fields only. */
export interface CadenceRow {
  readonly id: number; readonly sender: string; readonly recipient: string; readonly kind: string | null;
  readonly body: string; readonly atMs: number; readonly refs?: readonly string[];
}

/** Pure: does the body carry every line head once, with decision items ≤ decisionMax? */
export function cardFormat(body: string, policy: FedCadencePolicy): { ok: boolean; missing: string[]; decisions: number } {
  const rows = body.split('\n').map(l => l.trim().replace(/^[-*·]\s*/u, ''));
  const missing = policy.report.lines.filter(h => !rows.some(l => l.startsWith(h)));
  const head = policy.report.lines[policy.report.lines.length - 1] ?? '';
  const dLine = rows.find(l => l.startsWith(head)) ?? '';
  const rest = dLine.slice(head.length).replace(/^[^:：]*[:：]/u, '').trim();
  const decisions = !rest || /^(없음|none|-|0)$/iu.test(rest) ? 0 : rest.split(/\s*[;·|]\s*/u).filter(Boolean).length;
  return { ok: missing.length === 0 && decisions <= policy.report.decisionMax, missing, decisions };
}

export function isUrgent(row: CadenceRow, policy: FedCadencePolicy): boolean {
  const first = (row.body.split('\n')[0] ?? '').toUpperCase();
  const refs = (row.refs ?? []).map(r => r.toUpperCase());
  return policy.urgentTokens.some(t => first.includes(t) || refs.some(r => r.includes(t)));
}

export interface CadenceWindow {
  readonly startMs: number;
  readonly reports: ReadonlyArray<{ seat: string; arrived: boolean; formatOk: boolean; missing: string[]; id: number | null }>;
  readonly cosBrief: number | null;
  readonly opBulletin: number | null;
  readonly opInbound: number;
  readonly urgentPassed: number;
}

export interface CadenceReport {
  readonly windows: readonly CadenceWindow[];
  readonly arrivalRate: number; readonly formatRate: number | null; readonly cosRate: number;
  readonly bulletins: number; readonly bulletinTarget: number;
  readonly opInboundPerHourMax: number; readonly opInboundPerHourAvg: number;
  readonly urgentPassed: number;
  readonly alerts: readonly string[];
  readonly whyCard: readonly string[];
  readonly ok: boolean;
}

const hhmm = (ms: number): string => new Date(ms).toISOString().slice(11, 16) + 'Z';

/**
 * Pure: split [fromMs, toMs) into whole windows aligned on the window boundary and score each one.
 * A window counts only after the whole hour has elapsed: OP inbound is an hourly total.
 */
export function scoreCadence(policy: FedCadencePolicy, rows: readonly CadenceRow[], fromMs: number, toMs: number, nowMs = toMs): CadenceReport {
  const w = policy.windowMs;
  const windows: CadenceWindow[] = [];
  const sorted = [...rows].sort((a, b) => a.atMs - b.atMs || a.id - b.id);
  const kind = (r: CadenceRow) => (r.kind ?? '').toLowerCase();
  for (let t = Math.ceil(fromMs / w) * w; t + w <= Math.min(toMs, nowMs); t += w) {
    const reports = policy.coordinators.map(seat => {
      const hit = sorted.find(r => up(r.sender) === seat && up(r.recipient) === policy.report.to && policy.report.kinds.has(kind(r))
        && r.atMs >= t - policy.reportEarlyMs && r.atMs <= t + policy.reportDueMs);
      const f = hit ? cardFormat(hit.body, policy) : { ok: false, missing: [...policy.report.lines] };
      return { seat, arrived: !!hit, formatOk: f.ok, missing: f.missing, id: hit?.id ?? null };
    });
    const inWin = (r: CadenceRow, due: number) => r.atMs >= t && r.atMs <= t + due;
    const cos = sorted.find(r => up(r.sender) === policy.cos.seat && up(r.recipient) === policy.cos.to && policy.cos.kinds.has(kind(r)) && inWin(r, policy.cosDueMs));
    const op = sorted.find(r => up(r.sender) === policy.op.seat && policy.op.bulletinKinds.has(kind(r)) && inWin(r, policy.opDueMs));
    const hour = sorted.filter(r => r.atMs >= t && r.atMs < t + w);
    const toOp = hour.filter(r => up(r.recipient) === policy.op.seat);
    windows.push({ startMs: t, reports, cosBrief: cos?.id ?? null, opBulletin: op?.id ?? null,
      opInbound: toOp.filter(r => !isUrgent(r, policy)).length, urgentPassed: hour.filter(r => isUrgent(r, policy)).length });
  }
  const all = windows.flatMap(x => x.reports);
  const arrived = all.filter(r => r.arrived);
  const rate = (n: number, d: number) => (d ? n / d : 1);
  const arrivalRate = rate(arrived.length, all.length);
  const formatRate = arrived.length ? arrived.filter(r => r.formatOk).length / arrived.length : null;
  const cosRate = rate(windows.filter(x => x.cosBrief !== null).length, windows.length);
  const bulletins = windows.filter(x => x.opBulletin !== null).length;
  const bulletinTarget = Math.round(policy.targets.bulletinsPerDay * (windows.length * w) / 86_400_000);
  const inbound = windows.map(x => x.opInbound);
  const opMax = inbound.length ? Math.max(...inbound) : 0;
  const opAvg = inbound.length ? inbound.reduce((a, b) => a + b, 0) / inbound.length : 0;
  const alerts: string[] = []; const why: string[] = [];
  for (const x of windows) {
    const at = hhmm(x.startMs);
    for (const r of x.reports) {
      if (!r.arrived) { alerts.push(`${at} ${r.seat} 보고 누락`); why.push(`${r.seat}: ${at} 보고가 없습니다 — 왜? (막힘 코드 한 줄)`); }
      else if (!r.formatOk) { alerts.push(`${at} ${r.seat} 형식 위반 #${r.id} (빠짐: ${r.missing.join('·') || '결정 항목 초과'})`); why.push(`${r.seat}: ${at} 카드 #${r.id} 4줄 형식이 아닙니다 — 다음 창부터 KPI·원인·행동·결정 ≤${policy.report.decisionMax}`); }
    }
    if (x.cosBrief === null) alerts.push(`${at} COS 취합 누락`);
    if (x.opBulletin === null) alerts.push(`${at} OP 공보 누락`);
    if (x.opInbound > policy.targets.opInboundPerHourMax) alerts.push(`${at} OP 수신 ${x.opInbound}/h > ${policy.targets.opInboundPerHourMax}`);
  }
  const ok = windows.length > 0 && arrivalRate >= policy.targets.arrivalRateMin && opMax <= policy.targets.opInboundPerHourMax && bulletins >= bulletinTarget && cosRate === 1;
  return { windows, arrivalRate, formatRate, cosRate, bulletins, bulletinTarget, opInboundPerHourMax: opMax,
    opInboundPerHourAvg: opAvg, urgentPassed: windows.reduce((a, x) => a + x.urgentPassed, 0), alerts, whyCard: why, ok };
}

const pct = (n: number) => `${Math.round(n * 100)}%`;
/** The fed-board line. Pure. */
export function cadenceLine(r: CadenceReport, policy: FedCadencePolicy): string {
  return `케이던스 ${r.ok ? '✅' : '⚠'} 보고 ${pct(r.arrivalRate)}/${pct(policy.targets.arrivalRateMin)} · 형식 ${r.formatRate === null ? '해당 없음' : pct(r.formatRate)}`
    + ` · COS ${pct(r.cosRate)} · 공보 ${r.bulletins}/${r.bulletinTarget} · OP 수신 최대 ${r.opInboundPerHourMax}/h(≤${policy.targets.opInboundPerHourMax})`
    + ` · 긴급 통과 ${r.urgentPassed} · 창 ${r.windows.length}`;
}
