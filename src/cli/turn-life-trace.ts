// ── eln logs --category turn-life --trace <id> — 턴 단일 id 시간순 재구성 (TC P0 ② · 동작 변경 0) ──
// 순수 함수들은 원장 없이 합성 jsonl 행으로 검증한다. CLI 껍데기만 logs-cli 의 타깃 해석을 쓴다.
import { existsSync } from 'node:fs';
import { LogStore, type LogQuery, type LogStoreRow } from '../mss/logging/log-store.js';
import { resolveLogTargets } from './logs-cli.js';
import type { LogTargetOpts } from './logs-contract.js';

/** ① id 칸 표준: turnId·capsuleId(+eventId). 레거시 별칭까지 잡아 r1 보강 이전 관측 행도 재구성한다. */
export const TURN_LIFE_TRACE_ID_KEYS = ['turnId', 'capsuleId', 'eventId', 'turnSessionId', 'itemId', 'msgId', 'wakeupId', 'callId'] as const;

export function parseRowData(data: string | null): Record<string, unknown> {
  if (data === null || data === '') return {};
  try {
    const parsed = JSON.parse(data) as unknown;
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return {};
    return parsed as Record<string, unknown>;
  } catch { return {}; }
}

export function rowMatchesTraceId(row: Pick<LogStoreRow, 'data'>, id: string): boolean {
  if (id === '') return false;
  const data = parseRowData(row.data);
  return TURN_LIFE_TRACE_ID_KEYS.some((key) => data[key] === id);
}

/** 시간순(오래된→최근). 같은 ts_ms 면 원장 id 오름차로 안정화한다. */
export function collectTurnLifeTrace(rows: readonly LogStoreRow[], id: string): LogStoreRow[] {
  return rows.filter((row) => rowMatchesTraceId(row, id)).sort((a, b) => a.ts_ms - b.ts_ms || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

function renderDataFields(data: Record<string, unknown>): string {
  const parts: string[] = [];
  for (const key of Object.keys(data).sort()) {
    const value = data[key];
    if (value === undefined || value === null) continue;
    parts.push(`${key}=${typeof value === 'object' ? JSON.stringify(value) : String(value)}`);
  }
  return parts.join(' ');
}

export function renderTurnLifeTrace(rows: readonly LogStoreRow[], id: string, windowLabel = ''): string {
  const baseMs = rows.length > 0 ? rows[0].ts_ms : 0;
  const lines = rows.map((row, index) => {
    const fields = renderDataFields(parseRowData(row.data));
    const event = row.event.replace(/^turn-life:/, '');
    return `  #${index + 1}  ${row.ts}  +${row.ts_ms - baseMs}ms  ${event}${fields === '' ? '' : '  ' + fields}`;
  });
  return [`turn-life trace · id=${id} · 사건 ${rows.length}건${windowLabel === '' ? '' : ` (${windowLabel})`}`, ...lines].join('\n');
}

/** 최접순위 백분위 — 진단 p50/p95 에도 쓴다. */
export function percentile(nums: readonly number[], p: number): number | null {
  if (nums.length === 0) return null;
  const sorted = [...nums].sort((a, b) => a - b);
  const idx = Math.max(0, Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx];
}

export function parseSinceMs(spec: string): number | null {
  const m = /^(\d+)\s*(ms|s|m|h|d)$/.exec(spec.trim());
  if (m === null) return null;
  const unit = m[2] === 'ms' ? 1 : m[2] === 's' ? 1_000 : m[2] === 'm' ? 60_000 : m[2] === 'h' ? 3_600_000 : 86_400_000;
  return Number(m[1]) * unit;
}

export interface TurnLifeTraceCliOpts extends LogTargetOpts {
  /** 재구성할 id — turnId 또는 capsuleId(eventId 포함). */
  readonly trace: string;
  readonly since?: string;
  readonly until?: string;
}

/** 스토어를 직접 받는 핵심 — 합성 원장으로 검증한다. */
export function runTurnLifeTraceOnStores(
  traceId: string,
  query: LogQuery,
  stores: readonly LogStore[],
  out: { log: (line: string) => void } = console,
): number {
  const matched: LogStoreRow[] = [];
  for (const store of stores) for (const row of store.queryAll(query)) if (rowMatchesTraceId(row, traceId)) matched.push(row);
  const rows = collectTurnLifeTrace(matched, traceId);
  if (rows.length === 0) {
    out.log(`turn-life trace · id=${traceId} · 사건 0건 — 이 id가 붙은 관측 행이 없다`);
    return 1;
  }
  out.log(renderTurnLifeTrace(rows, traceId));
  return 0;
}

export async function runTurnLifeTraceCli(opts: TurnLifeTraceCliOpts, out: { log: (line: string) => void } = console): Promise<number> {
  const scope = resolveLogTargets(opts);
  if (scope.error !== undefined) { console.error(scope.error); return 1; }
  const query: LogQuery = { exactCategories: ['turn-life'] };
  if (opts.since !== undefined) {
    const sinceMs = parseSinceMs(opts.since);
    if (sinceMs === null) { console.error(`알 수 없는 --since: ${opts.since}`); return 1; }
    query.sinceMs = sinceMs;
  }
  if (opts.until !== undefined) {
    const untilMs = parseSinceMs(opts.until);
    if (untilMs === null) { console.error(`알 수 없는 --until: ${opts.until}`); return 1; }
    query.untilMs = untilMs;
  }
  const stores: LogStore[] = [];
  for (const target of scope.targets) if (existsSync(target.dbPath)) stores.push(new LogStore(target.dbPath, { readonly: true }));
  return runTurnLifeTraceOnStores(opts.trace, query, stores, out);
}
