// TM-STATUS-FLOW-BREACH-LINE (대표 12-18 «슈퍼 조율자 = 서브 일까지 끝까지» · AUD train-manager 오판): the KPI line of
// `eln loop agent <id> status`. A v3 tick that judged a flow KPI (last-tick.json flowKpiOk · controlKpiLine — tick-kpi.ts) owns the
// verdict: state.kpiOk/breachSince are the FLOW verdict, so printing the v2 card's control line («hot_file_churn … 충족») next to
// «위반 시작» read as «met yet breached» (12-18 10:3x). The flow line leads, the control line follows, and «위반 시작» shows only when
// the verdict in force is a breach (kpiOk === false — the same rule as kit/fleet-audit readFleetReading `since`).
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';

export interface StatusTick { readonly at?: unknown; readonly kpiLine?: unknown; readonly kpiOk?: unknown; readonly controlKpiLine?: unknown; readonly flowKpiOk?: unknown }
export interface StatusKpiIn {
  /** the v2 card's control KPI line (card.ts kpiLine — ends in 충족 · 위반 · 모름) or a listed v3 line · null = none */
  readonly cardLine: string | null;
  readonly lastKpi: number | null;
  /** state.json verdict (the newest tick's · flow when it judged one) */
  readonly kpiOk: boolean | null;
  readonly breachSince: string | null;
  readonly lastTickAt: string | null;
  readonly history: readonly (number | null)[];
  /** the agent's last-tick.json (null = none / unreadable) */
  readonly tick: StatusTick | null;
  readonly nowMs: number;
  /** op-world.yaml supervisors.stale_tick_min — an older verdict is «모름», never «충족» */
  readonly staleTickMin: number;
}
export interface StatusKpiOut { readonly kpiLine: string; readonly kpiOk: boolean | null; readonly breachSince: string | null; readonly stale: boolean; readonly line: string }

const word = (ok: boolean | null): string => (ok === true ? '충족' : ok === false ? '위반' : '모름');
const VERDICT_TAIL = / (충족|위반|모름)$/u;

/** Priority (r1 목자26 must 1·2): a breach in force (state kpiOk false) > a FRESH flow verdict (flowKpiOk null = 모름) > 모름.
 *  A stale or absent tick never reads as met: the verdict is 모름 unless the state holds a breach. */
export function statusKpiLine(i: StatusKpiIn): StatusKpiOut {
  const t = i.tick;
  const atOf = (v: unknown): number | null => (typeof v === 'string' && Number.isFinite(Date.parse(v)) ? Date.parse(v) : null);
  const tickAt = atOf(t?.at) ?? atOf(i.lastTickAt);
  const stale = tickAt === null || i.nowMs - tickAt > i.staleTickMin * 60_000;
  const flowShape = t !== null && typeof t.kpiLine === 'string' && typeof t.controlKpiLine === 'string' && 'flowKpiOk' in t;
  let kpiOk: boolean | null;
  if (i.kpiOk === false) kpiOk = false;
  else if (stale) kpiOk = null;
  else if (flowShape) kpiOk = t.flowKpiOk === null || typeof t.flowKpiOk !== 'boolean' ? null : typeof t.kpiOk === 'boolean' ? t.kpiOk && t.flowKpiOk : null;
  else kpiOk = i.kpiOk;
  const breachSince = kpiOk === false ? i.breachSince : null;
  const base = flowShape ? `${t.kpiLine as string} ${word(kpiOk)} · control ${stale ? (t.controlKpiLine as string).replace(VERDICT_TAIL, ' 모름') : t.controlKpiLine as string}`
    : i.cardLine ? (VERDICT_TAIL.test(i.cardLine) ? i.cardLine.replace(VERDICT_TAIL, ` ${word(kpiOk)}`) : `${i.cardLine} ${word(kpiOk)}`)
    : `KPI ${i.lastKpi ?? '?'} ${word(kpiOk)}`;
  const kpiLine = `${base}${stale ? ' · 틱 오래됨' : ''}`;
  return { kpiLine, kpiOk, breachSince, stale, line: `${kpiLine}${breachSince ? ` · 위반 시작 ${breachSince}` : ''} · 이력 ${i.history.slice(-8).map(v => v ?? '?').join(' ')}` };
}

/** last-tick.json in the agent home · null when absent or torn. */
export function readStatusTick(home: string): StatusTick | null {
  try { const j = JSON.parse(readFileSync(join(home, 'last-tick.json'), 'utf8')) as unknown; return j && typeof j === 'object' ? j as StatusTick : null; } catch { return null; }
}

/** op-world.yaml supervisors.stale_tick_min (the card's «stale tick» line) · unreadable → throws (no hidden default). */
export function statusStaleTickMin(root = resolve(import.meta.dir, '../..')): number {
  const p = join(root, 'graphs', 'policies', 'op-world.yaml');
  const v = (parse(readFileSync(p, 'utf8')) as { supervisors?: { stale_tick_min?: unknown } }).supervisors?.stale_tick_min;
  if (typeof v !== 'number' || v <= 0) throw new Error(`op-world policy: invalid supervisors.stale_tick_min (${p})`);
  return v;
}
