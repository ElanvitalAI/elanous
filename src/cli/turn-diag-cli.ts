// ── eln turn diag — 턴 생애 관측 요약 (TC P0 ③ · OBSERVE-TURN-LIFE-DIAG-COMPLETE ③ · 동작 변경 0 · 조회 전용) ──
// 순수 집계(computeTurnLifeDiag)는 합성 원장 행으로 검증한다. CLI 껍데기만 logs-cli 의 타깃 해석을 쓴다.
// 계약 v1.1 이름(TURN_STATES · TurnEventOutcome)은 타입 가져오기로만 재사용한다 — contract*.ts 편집 금지.
import { existsSync } from 'node:fs';
import type { Command } from 'commander';
import { LogStore, type LogQuery, type LogStoreRow } from '../mss/logging/log-store.js';
import { LOGS_SINCE_OPTION, parseSince, resolveLogTargets } from './logs-cli.js';
import { parseRowData, percentile } from './turn-life-trace.js';
import type { TURN_STATES, TurnEventOutcome } from '../turn-capsule/contract.js';

/** 계약 v1.1 TURN_STATES — 마지막 단계 깃발의 상태 공간(타입으로만 재사용). */
export type TurnFlag = (typeof TURN_STATES)[number];
/** 계약 v1.1 TurnEventOutcome — turn-end outcome 값 공간(타입으로만 재사용). */
const TURN_EVENT_OUTCOMES = ['responded', 'failed', 'cancelled', 'stopped'] as const;
/** 단계 깃발로 읽는 사건(turn-life: 접두를 뺀 이름이 TURN_STATES 멤버와 대응). */
const TURN_FLAG_EVENT_SUFFIXES = new Set(['idle', 'reserved', 'running', 'closing']);

function asTurnEventOutcome(value: unknown): TurnEventOutcome | null {
  return typeof value === 'string' && (TURN_EVENT_OUTCOMES as readonly string[]).includes(value) ? (value as TurnEventOutcome) : null;
}

function flagForEvent(event: string): TurnFlag | null {
  const suffix = event.replace(/^turn-life:/, '');
  return TURN_FLAG_EVENT_SUFFIXES.has(suffix) ? (suffix as TurnFlag) : null;
}

function dataTurnId(data: Record<string, unknown>): string | null {
  for (const key of ['turnId', 'turnSessionId'] as const) {
    const value = data[key];
    if (typeof value === 'string' && value !== '') return value;
  }
  return null;
}

function dataCapsuleId(data: Record<string, unknown>): string | null {
  for (const key of ['capsuleId', 'callId'] as const) {
    const value = data[key];
    if (typeof value === 'string' && value !== '') return value;
  }
  return null;
}

/** ms 표기 — 1000ms 이상은 초(소수 1자리), 미만은 그대로 ms, null 은 대시. */
export function formatMs(ms: number | null): string {
  if (ms === null) return '—';
  return ms >= 1000 ? `${(ms / 1000).toFixed(1)}s` : `${ms}ms`;
}

/** 턴 생애 관측 요약 숫자 — 9줄 표의 원천. */
export interface TurnDiagSummary {
  /** 창 안 관측 행 수. */
  readonly eventCount: number;
  /** 고유 turnId 수(정칸 turnId · 레거시 turnSessionId 까지). */
  readonly turnCount: number;
  /** turn-end elapsedMs p50·p95(최접순위). */
  readonly elapsedP50Ms: number | null;
  readonly elapsedP95Ms: number | null;
  /** 캡슐 상태(exit→done→open): 고유 캡슐 · 완료(ok/fail) · 미종료(open). */
  readonly capsuleCount: number;
  readonly capsuleOk: number;
  readonly capsuleFail: number;
  readonly capsuleOpen: number;
  /** 도착(seat-mail)→첫 turn-start 지연 p95. */
  readonly arrivalToStartP95Ms: number | null;
  /** event-while-busy action=drop — 깨움 버림 횟수. */
  readonly wakeupDrops: number;
  /** overlapped turn-start — 이중 턴 횟수. */
  readonly overlappedStarts: number;
  /** turn-end reason stalled|max_turns — 상한 횟수. */
  readonly cappedEnds: number;
  /** turn-start door=provider — 공급자 대체 횟수. */
  readonly providerDoors: number;
  /** 마지막 단계 깃발(계약 v1.1 TURN_STATES · 예: idle). */
  readonly lastFlag: TurnFlag | null;
  /** turn-end outcome 별 건수(계약 v1.1 TurnEventOutcome 키). */
  readonly outcomeCounts: Partial<Record<TurnEventOutcome, number>>;
}

/** 핵심 집계 — 원장 행에서 요약 숫자를 계산한다. 순수 함수 · 조회 전용(동작 변경 0). */
export function computeTurnLifeDiag(rows: readonly LogStoreRow[]): TurnDiagSummary {
  const sorted = [...rows].sort((a, b) => a.ts_ms - b.ts_ms || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const turnIds = new Set<string>();
  const capsuleSeen = new Set<string>();
  const capsuleExited = new Set<string>();
  const elapsedMsValues: number[] = [];
  const arrivalDelays: number[] = [];
  const outcomeCounts: Partial<Record<TurnEventOutcome, number>> = {};
  let capsuleOk = 0;
  let capsuleFail = 0;
  let wakeupDrops = 0;
  let overlappedStarts = 0;
  let cappedEnds = 0;
  let providerDoors = 0;
  let turnOpen = false;
  let lastFlag: TurnFlag | null = null;
  let pendingArrivalMs: number | null = null;
  for (const row of sorted) {
    const data = parseRowData(row.data);
    const turnId = dataTurnId(data);
    if (turnId !== null) turnIds.add(turnId);
    const flag = flagForEvent(row.event);
    if (flag !== null) lastFlag = flag;
    switch (row.event) {
      case 'turn-life:turn-start': {
        if (data.door === 'provider') providerDoors += 1;
        if (turnOpen) overlappedStarts += 1; // overlapped turn-start — 이중 턴
        turnOpen = true;
        if (pendingArrivalMs !== null) {
          arrivalDelays.push(Math.max(0, row.ts_ms - pendingArrivalMs)); // 도착→첫 turn-start 지연
          pendingArrivalMs = null;
        }
        break;
      }
      case 'turn-life:turn-end': {
        turnOpen = false;
        if (typeof data.elapsedMs === 'number' && Number.isFinite(data.elapsedMs)) elapsedMsValues.push(data.elapsedMs);
        if (data.reason === 'stalled' || data.reason === 'max_turns') cappedEnds += 1; // 상한
        const outcome = asTurnEventOutcome(data.outcome);
        if (outcome !== null) outcomeCounts[outcome] = (outcomeCounts[outcome] ?? 0) + 1;
        break;
      }
      case 'turn-life:capsule-enter': {
        const capsuleId = dataCapsuleId(data);
        if (capsuleId !== null) capsuleSeen.add(capsuleId);
        break;
      }
      case 'turn-life:capsule-exit': {
        const capsuleId = dataCapsuleId(data);
        if (capsuleId !== null) { capsuleSeen.add(capsuleId); capsuleExited.add(capsuleId); }
        if (data.success === true) capsuleOk += 1; else capsuleFail += 1; // exit→done
        break;
      }
      case 'turn-life:event-arrived': {
        if (data.source === 'seat-mail') pendingArrivalMs = row.ts_ms; // 도착(seat-mail-arrival)
        break;
      }
      case 'turn-life:event-while-busy': {
        if (data.action === 'drop') wakeupDrops += 1; // 깨움 버림
        break;
      }
      default:
        break;
    }
  }
  let capsuleOpen = 0;
  capsuleSeen.forEach((capsuleId) => { if (!capsuleExited.has(capsuleId)) capsuleOpen += 1; });
  return {
    eventCount: sorted.length,
    turnCount: turnIds.size,
    elapsedP50Ms: percentile(elapsedMsValues, 50),
    elapsedP95Ms: percentile(elapsedMsValues, 95),
    capsuleCount: capsuleSeen.size,
    capsuleOk,
    capsuleFail,
    capsuleOpen,
    arrivalToStartP95Ms: percentile(arrivalDelays, 95),
    wakeupDrops,
    overlappedStarts,
    cappedEnds,
    providerDoors,
    lastFlag,
    outcomeCounts,
  };
}

/** 요약 리터럴 — 머리줄 + 키: 값 9줄 표. */
export function renderTurnDiag(summary: TurnDiagSummary, seat: string, since: string): string {
  return [
    `turn diag · seat=${seat} · since=${since} · 사건 ${summary.eventCount}건`,
    `턴: ${summary.turnCount}`,
    `elapsedMs: p50 ${formatMs(summary.elapsedP50Ms)} / p95 ${formatMs(summary.elapsedP95Ms)}`,
    `캡슐: ${summary.capsuleCount} (ok ${summary.capsuleOk} · fail ${summary.capsuleFail} · 미종료 ${summary.capsuleOpen})`,
    `도착→시작 p95: ${formatMs(summary.arrivalToStartP95Ms)}`,
    `깨움 버림: ${summary.wakeupDrops}`,
    `이중 턴: ${summary.overlappedStarts}`,
    `상한(stalled·max_turns): ${summary.cappedEnds}`,
    `공급자(door=provider): ${summary.providerDoors}`,
    `마지막 단계: ${summary.lastFlag ?? '—'}`,
  ].join('\n');
}

/** 조회 범위 — 자리 좁힘과 머리줄 창 표기. */
export interface TurnDiagScope {
  /** data.seat 칸이 이 값인 사건만 센다(그 칸이 없는 행은 제외 — 원장이 자리 칸을 싣지 않으면 0건). */
  readonly seat?: string;
  /** 머리줄 since 표기(원본 --since 값 · 없으면 all). */
  readonly since?: string;
}

/** 스토어를 직접 받는 핵심 — 합성 원장으로 검증한다. */
export function runTurnDiagOnStores(
  query: LogQuery,
  stores: readonly LogStore[],
  scope: TurnDiagScope = {},
  out: { log: (line: string) => void } = console,
): number {
  const rows: LogStoreRow[] = [];
  for (const store of stores) {
    for (const row of store.queryAll(query)) {
      if (scope.seat === undefined || parseRowData(row.data).seat === scope.seat) rows.push(row);
    }
  }
  const summary = computeTurnLifeDiag(rows);
  if (summary.eventCount === 0) {
    out.log(`turn diag · seat=${scope.seat ?? 'all'} · since=${scope.since ?? 'all'} · 사건 0건 — 이 창에 turn-life 관측 행이 없다`);
    return 1;
  }
  out.log(renderTurnDiag(summary, scope.seat ?? 'all', scope.since ?? 'all'));
  return 0;
}

/** `eln turn diag` CLI 옵션. */
export interface TurnDiagCliOpts {
  readonly seat?: string;
  readonly since?: string;
}

export async function runTurnDiagCli(opts: TurnDiagCliOpts, out: { log: (line: string) => void } = console): Promise<number> {
  const scope = resolveLogTargets({}); // 현재 인스턴스 원장 — 조회 전용 스코프 해석은 logs 와 같은 것을 쓴다.
  if (scope.error !== undefined) { console.error(scope.error); return 1; }
  const query: LogQuery = { exactCategories: ['turn-life'] };
  if (opts.since !== undefined) {
    const sinceMs = parseSince(opts.since); // 30s/15m/2h/7d 상대 또는 ISO/epoch → epoch ms
    if (sinceMs === null) { console.error(`알 수 없는 --since: ${opts.since}`); return 1; }
    query.sinceMs = sinceMs;
  }
  const stores: LogStore[] = [];
  for (const target of scope.targets) if (existsSync(target.dbPath)) stores.push(new LogStore(target.dbPath, { readonly: true }));
  return runTurnDiagOnStores(query, stores, { seat: opts.seat, since: opts.since }, out);
}

/** `eln turn diag [--seat SEAT] [--since 1h|24h|…]` 등록부 — 조회 전용(동작 변경 0). */
export function registerTurnDiagCommands(program: Command): void {
  program
    .command('turn')
    .description('턴 생애 관측 — 조회 전용')
    .command('diag')
    .description('턴 생애 관측 요약 — 턴 수 · elapsedMs p50/p95 · 캡슐 · 도착 지연 · 깨움 버림 · 이중 턴 · 상한 · 공급자 문 · 마지막 단계 (TC P0 ③)')
    .option('--seat <seat>', '자리로 좁힘 — data.seat 칸이 이 값인 사건만 (그 칸이 없는 원장 행은 제외)')
    .option(...LOGS_SINCE_OPTION)
    .action(async (opts: TurnDiagCliOpts) => {
      const code = await runTurnDiagCli(opts);
      if (code !== 0) process.exitCode = code;
    });
}
