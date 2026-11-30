// JUDGE-LOAD-EFFECT-MEASURE (M7) — Federation Board weekly comparison reader, evaluator, and formatter.
//
// S: M7 requires Federation Board to always show weekly comparisons (this week vs previous week) of four judge-load
//    metrics: judge wait median (≤30 min), hold→close median (≤4 h), judging round count, and landings/h.
// C: prior attempts left missing/corrupt sources conflated with 0 or skipped weekly comparison and threshold evaluation.
// A: pure injectable operational reader over `judge-events/events.jsonl`, `hold-ledger/events.jsonl`, and
//    `land-graph/ledger.jsonl`. Missing, empty, or unreadable sources stay `null` («미확보», never 0) and fail closed.
//
// 세 얼굴: 관측 = `els status-board` ⊕ `renderFederationBoard` ⊕ `eln loop butler weekly-board` ·
//          판단 근거 = `readJudgeWeeklyComparison` (raw `kpiOk` against ≤30m / ≤4h; fail-closed on read/contract error) ·
//          수복과 인계 = explicit per-source status (`ok|missing|empty|error`) with reason so broken/missing ledgers surface immediately.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { effectiveInstanceRoot } from '../../instance/resolve.js';
import { eventMs, fixed, HOUR_MS, kpiOk, median, MINUTE_MS } from '../kpi/index.js';
import { foldJudgeEvents, loadJudgeWeeklyPolicy, readJudgeEventsLedger, type JudgeWeeklyPolicy } from './event-ledger.js';

export type SourceStatus = 'ok' | 'missing' | 'empty' | 'error';
export type WeeklyVerdict = 'pass' | 'fail' | 'unknown';

export interface SourceHealth {
  readonly status: SourceStatus;
  readonly reason?: string;
}

export interface WeeklyMetrics {
  readonly windowStart: string;
  readonly windowEnd: string;
  /** Median minutes from request to final terminal completion for requests closed in this week; null = unavailable. */
  readonly judgeWaitMedianMin: number | null;
  readonly judgeWaitSamples: number | null;
  /** Median hours from HOLD add to lift/expire for holds closed in this week; null = unavailable. */
  readonly holdCloseMedianHours: number | null;
  readonly holdCloseSamples: number | null;
  /** Unique (requestId, roundId) rounds started in this week; null = unavailable (empty week ≠ 0). */
  readonly judgeRounds: number | null;
  /** Unique logical requests without a terminal completion (snapshot at windowEnd for current week); null = unavailable. */
  readonly pendingRequests: number | null;
  /** Distinct live non-synthetic landed PRs in this week divided by 168h; null = unavailable (empty week ≠ 0). */
  readonly landingsPerHour: number | null;
  readonly landedPrs: number | null;
}

export interface WeeklyDelta {
  readonly judgeWaitMedianMin: number | null;
  readonly holdCloseMedianHours: number | null;
  readonly judgeRounds: number | null;
  readonly landingsPerHour: number | null;
}

export interface JudgeWeeklyComparison {
  readonly at: string;
  readonly stateRoot: string;
  readonly currentWeek: WeeklyMetrics;
  readonly previousWeek: WeeklyMetrics;
  readonly delta: WeeklyDelta;
  readonly targets: {
    readonly judgeWaitMedianMin: number;
    readonly holdCloseMedianHours: number;
  };
  readonly verdict: WeeklyVerdict;
  readonly verdictReason: string;
  readonly sources: {
    readonly judgeEvents: SourceHealth;
    readonly holdLedger: SourceHealth;
    readonly landGraph: SourceHealth;
  };
}

export interface WeeklyBoardIo {
  readonly now?: Date | number;
  readonly exists?: (path: string) => boolean;
  readonly readFile?: (path: string) => string;
  readonly policy?: JudgeWeeklyPolicy;
  readonly policyPath?: string;
}

type Row = Record<string, unknown>;

function readJsonlLedger(
  path: string,
  io: { readonly exists?: (p: string) => boolean; readonly readFile?: (p: string) => string },
): { readonly status: 'ok'; readonly rows: Row[] } | { readonly status: 'missing' } | { readonly status: 'error'; readonly reason: string } {
  const exists = io.exists ?? existsSync;
  const readFile = io.readFile ?? ((p: string) => readFileSync(p, 'utf8'));
  let present: boolean;
  try { present = exists(path); } catch (e) { return { status: 'error', reason: `exists failed: ${e instanceof Error ? e.message : String(e)}` }; }
  if (!present) return { status: 'missing' };
  let text: string;
  try { text = readFile(path); } catch (e) { return { status: 'error', reason: `read failed: ${e instanceof Error ? e.message : String(e)}` }; }
  const rows: Row[] = [];
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i]!.trim();
    if (!trimmed) continue;
    let parsed: unknown;
    try { parsed = JSON.parse(trimmed); }
    catch (e) { return { status: 'error', reason: `invalid JSON at line ${i + 1}: ${e instanceof Error ? e.message : String(e)}` }; }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { status: 'error', reason: `non-object JSON at line ${i + 1}` };
    }
    rows.push(parsed as Row);
  }
  return { status: 'ok', rows };
}

/** 0 = current week (now - window, now], 1 = previous week (now - 2*window, now - window], null = outside both windows. */
function weekBucket(tsMs: number, nowMs: number, windowMs: number): 0 | 1 | null {
  if (tsMs > nowMs - windowMs && tsMs <= nowMs) return 0;
  if (tsMs > nowMs - 2 * windowMs && tsMs <= nowMs - windowMs) return 1;
  return null;
}

function diffOrNull(curr: number | null, prev: number | null): number | null {
  return curr !== null && prev !== null ? curr - prev : null;
}

/**
 * Operational reader for Federation Board M7 weekly judge-load comparison.
 * Targets and window come from `graphs/policies/judge-weekly.yaml` (no hardcoded policy constants).
 * Every source is validated independently and fails closed: missing/empty/error never becomes 0.
 */
export function readJudgeWeeklyComparison(stateRoot: string, opts: WeeklyBoardIo = {}): JudgeWeeklyComparison {
  const nowMs = opts.now instanceof Date ? opts.now.getTime() : (opts.now ?? Date.now());
  const nowIso = new Date(nowMs).toISOString();
  const policy = opts.policy ?? loadJudgeWeeklyPolicy(opts.policyPath);
  if (policy.error) {
    const emptyWeek = (wStart: string, wEnd: string): WeeklyMetrics => ({
      windowStart: wStart, windowEnd: wEnd,
      judgeWaitMedianMin: null, judgeWaitSamples: null,
      holdCloseMedianHours: null, holdCloseSamples: null,
      judgeRounds: null, pendingRequests: null, landingsPerHour: null, landedPrs: null,
    });
    return {
      at: nowIso,
      stateRoot,
      currentWeek: emptyWeek(nowIso, nowIso),
      previousWeek: emptyWeek(nowIso, nowIso),
      delta: { judgeWaitMedianMin: null, holdCloseMedianHours: null, judgeRounds: null, landingsPerHour: null },
      targets: { judgeWaitMedianMin: policy.judgeWaitTargetMin, holdCloseMedianHours: policy.holdCloseTargetHours },
      verdict: 'unknown',
      verdictReason: `비교값 미산출 — 정책 읽기 실패(${policy.error})`,
      sources: {
        judgeEvents: { status: 'error', reason: policy.error },
        holdLedger: { status: 'error', reason: policy.error },
        landGraph: { status: 'error', reason: policy.error },
      },
    };
  }
  const windowHours = policy.windowHours;
  const windowMs = windowHours * HOUR_MS;
  const curStartIso = new Date(nowMs - windowMs).toISOString();
  const prevStartIso = new Date(nowMs - 2 * windowMs).toISOString();

  // 1) Judge events ledger (`judge-events/events.jsonl` · contract #239555/#239557/#240138)
  const judgeWaitBuckets: [number[], number[]] = [[], []];
  const judgeRoundBuckets: [number, number] = [0, 0];
  let judgePending: [number | null, number | null] = [null, null];
  let judgeSource: SourceHealth;

  const judgeRead = readJudgeEventsLedger(stateRoot, opts);
  if (judgeRead.status === 'missing') {
    judgeSource = { status: 'missing', reason: 'judge-events ledger absent' };
  } else if (judgeRead.status === 'error') {
    judgeSource = { status: 'error', reason: judgeRead.reason };
  } else if (judgeRead.rows.length === 0) {
    judgeSource = { status: 'empty', reason: 'judge-events ledger empty' };
  } else {
    const folded = foldJudgeEvents(judgeRead.rows);
    if (folded.status === 'invalid') {
      judgeSource = { status: 'error', reason: folded.reason };
    } else {
      judgeSource = { status: 'ok' };
      let pendingCurrent = 0;
      let pendingPrevious = 0;
      const prevBoundary = nowMs - windowMs;
      for (const req of folded.requests.values()) {
        // Count unique (requestId, roundId) started in each week.
        for (const round of req.rounds.values()) {
          const b = weekBucket(round.startedAtMs, nowMs, windowMs);
          if (b !== null) judgeRoundBuckets[b]++;
        }
        // Completed request wait = final terminal − request occurredAt, attributed to completion week.
        if (!req.isPending && req.lastTerminalAtMs !== null) {
          const b = weekBucket(req.lastTerminalAtMs, nowMs, windowMs);
          if (b !== null) judgeWaitBuckets[b].push((req.lastTerminalAtMs - req.requestedAtMs) / MINUTE_MS);
        }
        // Pending snapshot at each week boundary: requested on/before boundary and not yet terminated by that boundary.
        if (req.requestedAtMs <= nowMs && (req.isPending || (req.lastTerminalAtMs !== null && req.lastTerminalAtMs > nowMs))) {
          pendingCurrent++;
        }
        if (req.requestedAtMs <= prevBoundary && (req.isPending || (req.lastTerminalAtMs !== null && req.lastTerminalAtMs > prevBoundary))) {
          pendingPrevious++;
        }
      }
      judgePending = [pendingCurrent, pendingPrevious];
    }
  }

  // 2) Hold ledger (`hold-ledger/events.jsonl`)
  const holdCloseBuckets: [number[], number[]] = [[], []];
  let holdSource: SourceHealth;
  const holdRead = readJsonlLedger(join(stateRoot, 'hold-ledger', 'events.jsonl'), opts);
  if (holdRead.status === 'missing') {
    holdSource = { status: 'missing', reason: 'hold-ledger absent' };
  } else if (holdRead.status === 'error') {
    holdSource = { status: 'error', reason: holdRead.reason };
  } else if (holdRead.rows.length === 0) {
    holdSource = { status: 'empty', reason: 'hold-ledger empty' };
  } else {
    const opened = new Map<string, number>();
    const closed = new Set<string>();
    let errorReason: string | null = null;
    for (let i = 0; i < holdRead.rows.length; i++) {
      const row = holdRead.rows[i]!;
      const at = eventMs(typeof row.at === 'string' || typeof row.at === 'number' ? row.at : null);
      const op = String(row.op ?? '');
      if (typeof row.id !== 'string' || !row.id.trim() || at === null || !['add', 'narrow', 'lift', 'expire'].includes(op)) {
        errorReason = `invalid hold row ${i}`;
        break;
      }
      if (op === 'add') {
        if (opened.has(row.id)) { errorReason = `duplicate hold add: ${row.id}`; break; }
        opened.set(row.id, at);
      } else if (op === 'lift' || op === 'expire') {
        const start = opened.get(row.id);
        if (start === undefined || closed.has(row.id) || at < start) {
          errorReason = `invalid hold close: ${row.id}`;
          break;
        }
        closed.add(row.id);
        const b = weekBucket(at, nowMs, windowMs);
        if (b !== null) holdCloseBuckets[b].push((at - start) / HOUR_MS);
      }
    }
    holdSource = errorReason ? { status: 'error', reason: errorReason } : { status: 'ok' };
  }

  // 3) Land-graph ledger (`land-graph/ledger.jsonl`)
  const landPrBuckets: [Set<number>, Set<number>] = [new Set(), new Set()];
  let landSource: SourceHealth;
  const landRead = readJsonlLedger(join(stateRoot, 'land-graph', 'ledger.jsonl'), opts);
  if (landRead.status === 'missing') {
    landSource = { status: 'missing', reason: 'land-graph ledger absent' };
  } else if (landRead.status === 'error') {
    landSource = { status: 'error', reason: landRead.reason };
  } else if (landRead.rows.length === 0) {
    landSource = { status: 'empty', reason: 'land-graph ledger empty' };
  } else {
    let errorReason: string | null = null;
    for (let i = 0; i < landRead.rows.length; i++) {
      const row = landRead.rows[i]!;
      if (row.event !== 'landed') continue;
      if (row.mode !== 'live' && row.mode !== 'shadow') { errorReason = `invalid landed mode at row ${i}`; break; }
      if (row.mode !== 'live' || row.synthetic === true) continue;
      const rawAt = row.at ?? row.doneAt;
      const ts = eventMs(typeof rawAt === 'string' || typeof rawAt === 'number' ? rawAt : null);
      if (ts === null || !Number.isInteger(row.pr) || (row.pr as number) <= 0) {
        errorReason = `invalid landed row ${i}`;
        break;
      }
      const b = weekBucket(ts, nowMs, windowMs);
      if (b !== null) landPrBuckets[b].add(row.pr as number);
    }
    landSource = errorReason ? { status: 'error', reason: errorReason } : { status: 'ok' };
  }

  const buildWeek = (idx: 0 | 1, windowStart: string, windowEnd: string): WeeklyMetrics => {
    const judgeOk = judgeSource.status === 'ok';
    const holdOk = holdSource.status === 'ok';
    const landOk = landSource.status === 'ok';
    const waitList = judgeWaitBuckets[idx];
    const holdList = holdCloseBuckets[idx];
    const rounds = judgeRoundBuckets[idx];
    const landCount = landPrBuckets[idx].size;
    return {
      windowStart,
      windowEnd,
      judgeWaitMedianMin: judgeOk ? median(waitList) : null,
      judgeWaitSamples: judgeOk && waitList.length > 0 ? waitList.length : null,
      holdCloseMedianHours: holdOk ? median(holdList) : null,
      holdCloseSamples: holdOk && holdList.length > 0 ? holdList.length : null,
      // Empty week stays null (never fabricated as 0).
      judgeRounds: judgeOk && rounds > 0 ? rounds : null,
      pendingRequests: judgeOk ? judgePending[idx] : null,
      landingsPerHour: landOk && landCount > 0 ? landCount / windowHours : null,
      landedPrs: landOk && landCount > 0 ? landCount : null,
    };
  };

  const currentWeek = buildWeek(0, curStartIso, nowIso);
  const previousWeek = buildWeek(1, prevStartIso, curStartIso);
  const delta: WeeklyDelta = {
    judgeWaitMedianMin: diffOrNull(currentWeek.judgeWaitMedianMin, previousWeek.judgeWaitMedianMin),
    holdCloseMedianHours: diffOrNull(currentWeek.holdCloseMedianHours, previousWeek.holdCloseMedianHours),
    judgeRounds: diffOrNull(currentWeek.judgeRounds, previousWeek.judgeRounds),
    landingsPerHour: diffOrNull(currentWeek.landingsPerHour, previousWeek.landingsPerHour),
  };

  // Raw-value threshold evaluation (kit/kpi kpiOk — never rounded before judging).
  const waitOk = judgeSource.status === 'ok'
    ? kpiOk({ target: policy.judgeWaitTargetMin, dir: 'at_most' }, currentWeek.judgeWaitMedianMin)
    : null;
  const holdOk = holdSource.status === 'ok'
    ? kpiOk({ target: policy.holdCloseTargetHours, dir: 'at_most' }, currentWeek.holdCloseMedianHours)
    : null;

  let verdict: WeeklyVerdict;
  let verdictReason: string;
  if (judgeSource.status === 'error' || holdSource.status === 'error') {
    verdict = 'unknown';
    const errs = [
      judgeSource.status === 'error' ? `판정 기록 읽기 실패(${judgeSource.reason ?? 'error'})` : null,
      holdSource.status === 'error' ? `보류 기록 읽기 실패(${holdSource.reason ?? 'error'})` : null,
    ].filter(Boolean);
    verdictReason = `비교값 미산출 — ${errs.join(' · ')}`;
  } else if (waitOk === true && holdOk === true) {
    verdict = 'pass';
    verdictReason = `이번 주 대기 중앙값 ${fixed(currentWeek.judgeWaitMedianMin, 1)}m ≤ ${policy.judgeWaitTargetMin}m · 보류→닫힘 ${fixed(currentWeek.holdCloseMedianHours, 2)}h ≤ ${policy.holdCloseTargetHours}h`;
  } else if (waitOk === false || holdOk === false) {
    verdict = 'fail';
    const misses = [
      waitOk === false ? `대기 중앙값 ${fixed(currentWeek.judgeWaitMedianMin, 1)}m > ${policy.judgeWaitTargetMin}m` : null,
      holdOk === false ? `보류→닫힘 ${fixed(currentWeek.holdCloseMedianHours, 2)}h > ${policy.holdCloseTargetHours}h` : null,
    ].filter(Boolean);
    verdictReason = `기준 초과 — ${misses.join(' · ')}`;
  } else {
    verdict = 'unknown';
    const missing = [
      waitOk === null ? '이번 주 판정 대기 미확보' : null,
      holdOk === null ? '이번 주 보류→닫힘 미확보' : null,
    ].filter(Boolean);
    verdictReason = `판정 미확보 — ${missing.join(' · ')}`;
  }

  return {
    at: nowIso,
    stateRoot,
    currentWeek,
    previousWeek,
    delta,
    targets: { judgeWaitMedianMin: policy.judgeWaitTargetMin, holdCloseMedianHours: policy.holdCloseTargetHours },
    verdict,
    verdictReason,
    sources: { judgeEvents: judgeSource, holdLedger: holdSource, landGraph: landSource },
  };
}

const fmtNum = (value: number | null, digits: number, suffix: string): string => (
  value === null ? '미확보' : `${value.toFixed(digits)}${suffix}`
);

const fmtInt = (value: number | null): string => (value === null ? '미확보' : String(value));

const fmtSigned = (value: number | null, digits: number, suffix: string): string => {
  if (value === null) return '미산출';
  const sign = value > 0 ? '+' : '';
  return `${sign}${value.toFixed(digits)}${suffix}`;
};

const fmtSignedInt = (value: number | null): string => {
  if (value === null) return '미산출';
  return `${value > 0 ? '+' : ''}${value}`;
};

const verdictTag = (v: WeeklyVerdict): string => (v === 'pass' ? 'PASS' : v === 'fail' ? 'FAIL' : '미확보');

function formatWeekRow(label: string, w: WeeklyMetrics): string {
  return `  ${label}: 판정 대기 중앙값 ${fmtNum(w.judgeWaitMedianMin, 1, 'm')} · 보류→닫힘 ${fmtNum(w.holdCloseMedianHours, 2, 'h')} · 라운드 ${fmtInt(w.judgeRounds)} · 착지/h ${fmtNum(w.landingsPerHour, 2, '/h')}`;
}

/** Multi-line Federation Board weekly comparison block (always displayed on Federation Board). */
export function formatJudgeWeeklyBoardLines(report: JudgeWeeklyComparison): string[] {
  const { currentWeek, previousWeek, delta } = report;
  const anyError = Object.values(report.sources).some(s => s.status === 'error');
  const allDeltaNull = delta.judgeWaitMedianMin === null
    && delta.holdCloseMedianHours === null
    && delta.judgeRounds === null
    && delta.landingsPerHour === null;
  const deltaLine = allDeltaNull
    ? `  주간 비교(이번−직전): 비교값 미산출 (${anyError ? '기록 읽기 실패' : '비교 대상 주 기록 없음'})`
    : `  주간 비교(이번−직전): 판정 대기 ${fmtSigned(delta.judgeWaitMedianMin, 1, 'm')} · 보류→닫힘 ${fmtSigned(delta.holdCloseMedianHours, 2, 'h')} · 라운드 ${fmtSignedInt(delta.judgeRounds)} · 착지/h ${fmtSigned(delta.landingsPerHour, 2, '/h')}`;
  return [
    `⚖ 판정국 주간 효과(M7) [${verdictTag(report.verdict)}] — 목표 대기 ≤${report.targets.judgeWaitMedianMin}m · 보류→닫힘 ≤${report.targets.holdCloseMedianHours}h (${report.verdictReason})`,
    formatWeekRow('이번 주(7d)', currentWeek),
    formatWeekRow('직전 주(7d)', previousWeek),
    deltaLine,
  ];
}

/** Compact one-line summary for narrow boards. */
export function formatJudgeWeeklySummaryLine(report: JudgeWeeklyComparison): string {
  const c = report.currentWeek;
  const d = report.delta;
  return `⚖ M7[${verdictTag(report.verdict)}] 대기 ${fmtNum(c.judgeWaitMedianMin, 1, 'm')}(${fmtSigned(d.judgeWaitMedianMin, 1, 'm')}) · 보류 ${fmtNum(c.holdCloseMedianHours, 2, 'h')}(${fmtSigned(d.holdCloseMedianHours, 2, 'h')}) · 라운드 ${fmtInt(c.judgeRounds)}(${fmtSignedInt(d.judgeRounds)}) · 착지 ${fmtNum(c.landingsPerHour, 2, '/h')}(${fmtSigned(d.landingsPerHour, 2, '/h')})`;
}

/** Parse `--json`, `--state-dir <dir>`, `--now <iso>` when run directly as a CLI helper. */
export function runWeeklyBoardCli(argv: readonly string[]): { readonly exitCode: number; readonly output: string } {
  let json = false;
  let stateDir: string | undefined;
  let now: number | undefined;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === '--json') json = true;
    else if (a === '--state-dir' && i + 1 < argv.length) stateDir = argv[++i];
    else if (a === '--now' && i + 1 < argv.length) {
      const parsed = eventMs(argv[++i]);
      if (parsed === null) return { exitCode: 2, output: 'weekly-board: invalid --now timestamp\n' };
      now = parsed;
    }
  }
  const root = stateDir ?? effectiveInstanceRoot();
  const report = readJudgeWeeklyComparison(root, now !== undefined ? { now } : {});
  return {
    exitCode: 0,
    output: json ? `${JSON.stringify(report, null, 2)}\n` : `${formatJudgeWeeklyBoardLines(report).join('\n')}\n`,
  };
}

if (import.meta.main) {
  const res = runWeeklyBoardCli(process.argv.slice(2));
  if (res.exitCode !== 0) {
    process.stderr.write(res.output);
    process.exitCode = res.exitCode;
  } else {
    process.stdout.write(res.output);
  }
}
