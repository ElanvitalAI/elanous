import { afterEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { renderFederationBoard } from '../../tui/widgets/scenes/federation-board.js';
import { FEDERATION_BOARD_FIXTURE } from '../../tui/widgets/scenes/fixtures.js';
import { cells } from '../../tui/widgets/text.js';
import { HOUR_MS, MINUTE_MS } from '../kpi/index.js';
import { JUDGE_EVENT_SCHEMA, type JudgeEvent } from './event-ledger.js';
import {
  formatJudgeWeeklyBoardLines,
  formatJudgeWeeklySummaryLine,
  readJudgeWeeklyComparison,
  runWeeklyBoardCli,
} from './weekly-board.js';

const NOW = Date.parse('2026-11-30T12:00:00.000Z');
const DAY = 24 * HOUR_MS;

const dirs: string[] = [];
const tempRoot = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'judge-weekly-board-'));
  dirs.push(dir);
  return dir;
};

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function writeJsonl(root: string, rel: string, rows: readonly unknown[]): void {
  const full = join(root, rel);
  mkdirSync(join(full, '..'), { recursive: true });
  writeFileSync(full, rows.map(r => JSON.stringify(r)).join('\n') + (rows.length ? '\n' : ''));
}

const iso = (ms: number): string => new Date(ms).toISOString();

function judgePair(id: string, cellId: string, reqMs: number, waitMin: number, rounds = 1): JudgeEvent[] {
  const events: JudgeEvent[] = [{
    schemaVersion: JUDGE_EVENT_SCHEMA,
    eventId: `${id}-req`,
    eventType: 'request',
    requestId: id,
    occurredAt: iso(reqMs),
    producer: 'judge-butler',
    cellId,
  }];
  for (let r = 1; r <= rounds; r++) {
    const isLast = r === rounds;
    const endMs = isLast ? reqMs + waitMin * MINUTE_MS : reqMs + Math.floor((waitMin * MINUTE_MS * r) / (rounds + 1));
    events.push({
      schemaVersion: JUDGE_EVENT_SCHEMA,
      eventId: `${id}-r${r}-term`,
      eventType: 'terminal',
      requestId: id,
      roundId: `r-${r}`,
      attemptId: 'a-1',
      occurredAt: iso(endMs),
      producer: 'judge-butler',
      cellId,
      terminalState: isLast ? 'completed' : 'failed',
      verdict: isLast ? 'green' : 'refused',
    });
  }
  return events;
}

describe('JUDGE-LOAD-EFFECT-MEASURE weekly comparison', () => {
  test('done-when PASS: injects current & previous week records and verifies exact metrics, weekly delta, and PASS (≤30m, ≤4h)', () => {
    const root = tempRoot();
    // Current week (NOW - 7d, NOW]:
    //   judge waits: 10m, 20m, 30m → median = 20m (≤30m), rounds = 1 + 2 + 1 = 4
    //   holds: 1h, 3h → median = 2h (≤4h)
    //   landed live PRs: 168 distinct PRs (plus 1 duplicate PR + 1 synthetic + 1 shadow ignored) → 1.00/h
    // Previous week (NOW - 14d, NOW - 7d]:
    //   judge waits: 40m, 50m, 60m → median = 50m, rounds = 2 + 2 + 2 = 6
    //   holds: 5h, 7h → median = 6h
    //   landed live PRs: 84 distinct PRs → 0.50/h
    const judgeRows: JudgeEvent[] = [
      ...judgePair('cur-1', 'C1', NOW - 2 * DAY, 10, 1),
      ...judgePair('cur-2', 'C2', NOW - 3 * DAY, 20, 2),
      ...judgePair('cur-3', 'C3', NOW - 4 * DAY, 30, 1),
      ...judgePair('prev-1', 'P1', NOW - 9 * DAY, 40, 2),
      ...judgePair('prev-2', 'P2', NOW - 10 * DAY, 50, 2),
      ...judgePair('prev-3', 'P3', NOW - 11 * DAY, 60, 2),
    ];
    writeJsonl(root, 'judge-events/events.jsonl', judgeRows);

    writeJsonl(root, 'hold-ledger/events.jsonl', [
      { id: 'H-cur-1', op: 'add', at: iso(NOW - 2 * DAY - 1 * HOUR_MS) },
      { id: 'H-cur-1', op: 'lift', at: iso(NOW - 2 * DAY) },
      { id: 'H-cur-2', op: 'add', at: iso(NOW - 1 * DAY - 3 * HOUR_MS) },
      { id: 'H-cur-2', op: 'expire', at: iso(NOW - 1 * DAY) },
      { id: 'H-prev-1', op: 'add', at: iso(NOW - 9 * DAY - 5 * HOUR_MS) },
      { id: 'H-prev-1', op: 'lift', at: iso(NOW - 9 * DAY) },
      { id: 'H-prev-2', op: 'add', at: iso(NOW - 10 * DAY - 7 * HOUR_MS) },
      { id: 'H-prev-2', op: 'expire', at: iso(NOW - 10 * DAY) },
    ]);

    const landRows: unknown[] = [];
    for (let i = 1; i <= 168; i++) landRows.push({ event: 'landed', mode: 'live', pr: 40000 + i, at: iso(NOW - i * (HOUR_MS / 2)) });
    landRows.push({ event: 'landed', mode: 'live', pr: 40001, at: iso(NOW - HOUR_MS) }); // duplicate PR in same week
    landRows.push({ event: 'landed', mode: 'live', pr: 49999, synthetic: true, at: iso(NOW - HOUR_MS) }); // synthetic excluded
    landRows.push({ event: 'landed', mode: 'shadow', pr: 49998, at: iso(NOW - HOUR_MS) }); // shadow excluded
    for (let i = 1; i <= 84; i++) landRows.push({ event: 'landed', mode: 'live', pr: 39000 + i, at: iso(NOW - 8 * DAY - i * HOUR_MS) });
    writeJsonl(root, 'land-graph/ledger.jsonl', landRows);

    const report = readJudgeWeeklyComparison(root, { now: NOW });
    expect(report.verdict).toBe('pass');
    expect(report.currentWeek.judgeWaitMedianMin).toBe(20);
    expect(report.currentWeek.holdCloseMedianHours).toBe(2);
    expect(report.currentWeek.judgeRounds).toBe(4);
    expect(report.currentWeek.pendingRequests).toBe(0);
    expect(report.currentWeek.landingsPerHour).toBeCloseTo(1.0, 6);

    expect(report.previousWeek.judgeWaitMedianMin).toBe(50);
    expect(report.previousWeek.holdCloseMedianHours).toBe(6);
    expect(report.previousWeek.judgeRounds).toBe(6);
    expect(report.previousWeek.landingsPerHour).toBeCloseTo(0.5, 6);

    expect(report.delta.judgeWaitMedianMin).toBe(-30);
    expect(report.delta.holdCloseMedianHours).toBe(-4);
    expect(report.delta.judgeRounds).toBe(-2);
    expect(report.delta.landingsPerHour).toBeCloseTo(0.5, 6);

    const lines = formatJudgeWeeklyBoardLines(report);
    expect(lines[0]).toContain('[PASS]');
    expect(lines[1]).toContain('이번 주(7d)');
    expect(lines[1]).toContain('20.0m');
    expect(lines[1]).toContain('2.00h');
    expect(lines[1]).toContain('라운드 4');
    expect(lines[1]).toContain('1.00/h');
    expect(lines[2]).toContain('직전 주(7d)');
    expect(lines[2]).toContain('50.0m');
    expect(lines[3]).toContain('-30.0m');
    expect(lines[3]).toContain('-4.00h');
    expect(lines[3]).toContain('-2');
    expect(lines[3]).toContain('+0.50/h');

    expect(formatJudgeWeeklySummaryLine(report)).toContain('M7[PASS]');

    // CLI runner returns matching JSON and text
    const cli = runWeeklyBoardCli(['--json', '--state-dir', root, '--now', iso(NOW)]);
    expect(cli.exitCode).toBe(0);
    expect(JSON.parse(cli.output).verdict).toBe('pass');
  });

  test('raw threshold boundaries: 30.0m & 4.0h is PASS; 30.1m or 4.01h is FAIL', () => {
    const exactRoot = tempRoot();
    writeJsonl(exactRoot, 'judge-events/events.jsonl', judgePair('b-1', 'C1', NOW - DAY, 30, 1));
    writeJsonl(exactRoot, 'hold-ledger/events.jsonl', [
      { id: 'H-1', op: 'add', at: iso(NOW - DAY - 4 * HOUR_MS) },
      { id: 'H-1', op: 'lift', at: iso(NOW - DAY) },
    ]);
    expect(readJudgeWeeklyComparison(exactRoot, { now: NOW }).verdict).toBe('pass');

    const slowWaitRoot = tempRoot();
    writeJsonl(slowWaitRoot, 'judge-events/events.jsonl', judgePair('b-2', 'C1', NOW - DAY, 30.1, 1));
    writeJsonl(slowWaitRoot, 'hold-ledger/events.jsonl', [
      { id: 'H-1', op: 'add', at: iso(NOW - DAY - 2 * HOUR_MS) },
      { id: 'H-1', op: 'lift', at: iso(NOW - DAY) },
    ]);
    const slowWait = readJudgeWeeklyComparison(slowWaitRoot, { now: NOW });
    expect(slowWait.verdict).toBe('fail');
    expect(slowWait.verdictReason).toContain('30.1m > 30m');

    const slowHoldRoot = tempRoot();
    writeJsonl(slowHoldRoot, 'judge-events/events.jsonl', judgePair('b-3', 'C1', NOW - DAY, 15, 1));
    writeJsonl(slowHoldRoot, 'hold-ledger/events.jsonl', [
      { id: 'H-1', op: 'add', at: iso(NOW - DAY - 4.01 * HOUR_MS) },
      { id: 'H-1', op: 'lift', at: iso(NOW - DAY) },
    ]);
    const slowHold = readJudgeWeeklyComparison(slowHoldRoot, { now: NOW });
    expect(slowHold.verdict).toBe('fail');
    expect(slowHold.verdictReason).toContain('4.01h > 4h');
  });

  test('failure path 1 (판정 기록 읽기 실패 주입): I/O failure or corrupt ledger yields uncomputed comparison & unknown verdict', () => {
    const root = tempRoot();
    writeJsonl(root, 'hold-ledger/events.jsonl', [
      { id: 'H-1', op: 'add', at: iso(NOW - DAY - 2 * HOUR_MS) },
      { id: 'H-1', op: 'lift', at: iso(NOW - DAY) },
    ]);

    // Injected I/O read failure on judge-events ledger
    const ioFail = readJudgeWeeklyComparison(root, {
      now: NOW,
      exists: (p) => p.endsWith('judge-events/events.jsonl') || p.endsWith('hold-ledger/events.jsonl'),
      readFile: (p) => {
        if (p.endsWith('judge-events/events.jsonl')) throw new Error('EACCES: permission denied');
        return JSON.stringify({ id: 'H-1', op: 'add', at: iso(NOW - DAY - 2 * HOUR_MS) }) + '\n'
          + JSON.stringify({ id: 'H-1', op: 'lift', at: iso(NOW - DAY) }) + '\n';
      },
    });
    expect(ioFail.sources.judgeEvents.status).toBe('error');
    expect(ioFail.sources.judgeEvents.reason).toContain('EACCES');
    expect(ioFail.currentWeek.judgeWaitMedianMin).toBeNull();
    expect(ioFail.currentWeek.judgeRounds).toBeNull();
    expect(ioFail.delta.judgeWaitMedianMin).toBeNull();
    expect(ioFail.delta.judgeRounds).toBeNull();
    expect(ioFail.verdict).toBe('unknown');
    expect(ioFail.verdictReason).toContain('비교값 미산출');
    const lines = formatJudgeWeeklyBoardLines(ioFail);
    expect(lines.join('\n')).toContain('비교값 미산출');
    expect(lines.join('\n')).toContain('미확보');

    // Corrupt contract violation (duplicate round terminal) fails closed
    const badRoot = tempRoot();
    writeJsonl(badRoot, 'judge-events/events.jsonl', [
      { schemaVersion: JUDGE_EVENT_SCHEMA, eventId: 'e1', eventType: 'request', requestId: 'r1', occurredAt: iso(NOW - DAY), producer: 'judge-butler', cellId: 'C1' },
      { schemaVersion: JUDGE_EVENT_SCHEMA, eventId: 'e2', eventType: 'terminal', requestId: 'r1', roundId: 'rd1', attemptId: 'a1', occurredAt: iso(NOW - DAY + 10 * MINUTE_MS), producer: 'judge-butler', cellId: 'C1', terminalState: 'completed' },
      { schemaVersion: JUDGE_EVENT_SCHEMA, eventId: 'e3', eventType: 'terminal', requestId: 'r1', roundId: 'rd1', attemptId: 'a2', occurredAt: iso(NOW - DAY + 15 * MINUTE_MS), producer: 'judge-butler', cellId: 'C1', terminalState: 'failed' },
    ]);
    const corrupt = readJudgeWeeklyComparison(badRoot, { now: NOW });
    expect(corrupt.sources.judgeEvents.status).toBe('error');
    expect(corrupt.currentWeek.judgeWaitMedianMin).toBeNull();
    expect(corrupt.verdict).toBe('unknown');
  });

  test('failure path 2 (기록이 없는 주 주입): empty ledgers or empty week stay null/미확보, never misread as 0 or false PASS', () => {
    // 2a. Missing / empty ledgers
    const emptyRoot = tempRoot();
    writeJsonl(emptyRoot, 'judge-events/events.jsonl', []);
    writeJsonl(emptyRoot, 'hold-ledger/events.jsonl', []);
    writeJsonl(emptyRoot, 'land-graph/ledger.jsonl', []);

    const emptyReport = readJudgeWeeklyComparison(emptyRoot, { now: NOW });
    expect(emptyReport.verdict).toBe('unknown');
    expect(emptyReport.currentWeek.judgeWaitMedianMin).toBeNull();
    expect(emptyReport.currentWeek.holdCloseMedianHours).toBeNull();
    expect(emptyReport.currentWeek.judgeRounds).toBeNull();
    expect(emptyReport.currentWeek.landingsPerHour).toBeNull();
    expect(emptyReport.previousWeek.judgeWaitMedianMin).toBeNull();
    expect(emptyReport.delta.judgeWaitMedianMin).toBeNull();

    const emptyText = formatJudgeWeeklyBoardLines(emptyReport).join('\n');
    expect(emptyText).toContain('[미확보]');
    expect(emptyText).toContain('비교값 미산출');
    expect(emptyText).not.toContain('0.0m');
    expect(emptyText).not.toContain('0.00h');
    expect(emptyText).not.toContain('라운드 0');
    expect(emptyText).not.toContain('0.00/h');

    // 2b. Previous week has records, current week has NONE → current week must be null (never 0 / never PASS)
    const prevOnlyRoot = tempRoot();
    writeJsonl(prevOnlyRoot, 'judge-events/events.jsonl', judgePair('prev-only', 'P1', NOW - 10 * DAY, 20, 2));
    writeJsonl(prevOnlyRoot, 'hold-ledger/events.jsonl', [
      { id: 'H-prev', op: 'add', at: iso(NOW - 10 * DAY - 2 * HOUR_MS) },
      { id: 'H-prev', op: 'lift', at: iso(NOW - 10 * DAY) },
    ]);
    writeJsonl(prevOnlyRoot, 'land-graph/ledger.jsonl', [
      { event: 'landed', mode: 'live', pr: 40010, at: iso(NOW - 10 * DAY) },
    ]);

    const prevOnly = readJudgeWeeklyComparison(prevOnlyRoot, { now: NOW });
    expect(prevOnly.previousWeek.judgeWaitMedianMin).toBe(20);
    expect(prevOnly.previousWeek.holdCloseMedianHours).toBe(2);
    expect(prevOnly.previousWeek.judgeRounds).toBe(2);
    expect(prevOnly.previousWeek.landingsPerHour).toBeCloseTo(1 / 168, 6);
    expect(prevOnly.currentWeek.judgeWaitMedianMin).toBeNull();
    expect(prevOnly.currentWeek.holdCloseMedianHours).toBeNull();
    expect(prevOnly.currentWeek.judgeRounds).toBeNull();
    expect(prevOnly.currentWeek.landingsPerHour).toBeNull();
    expect(prevOnly.delta.judgeWaitMedianMin).toBeNull();
    expect(prevOnly.delta.holdCloseMedianHours).toBeNull();
    expect(prevOnly.verdict).toBe('unknown');
  });

  test('renderFederationBoard renders weekly comparison block cleanly within 80 and 40 columns', () => {
    const root = tempRoot();
    writeJsonl(root, 'judge-events/events.jsonl', [
      ...judgePair('cur-1', 'C1', NOW - 2 * DAY, 15, 1),
      ...judgePair('prev-1', 'P1', NOW - 9 * DAY, 45, 3),
    ]);
    writeJsonl(root, 'hold-ledger/events.jsonl', [
      { id: 'H-1', op: 'add', at: iso(NOW - 2 * DAY - 2 * HOUR_MS) },
      { id: 'H-1', op: 'lift', at: iso(NOW - 2 * DAY) },
    ]);
    const judgeWeekly = readJudgeWeeklyComparison(root, { now: NOW });

    const lines80 = renderFederationBoard({ ...FEDERATION_BOARD_FIXTURE, judgeWeekly }, 80);
    for (const line of lines80) expect(cells(line)).toBeLessThanOrEqual(80);
    expect(lines80.join('\n')).toContain('판정국 주간 효과(M7) [PASS]');
    expect(lines80.join('\n')).toContain('이번 주(7d)');
    expect(lines80.join('\n')).toContain('직전 주(7d)');

    const lines40 = renderFederationBoard({ ...FEDERATION_BOARD_FIXTURE, judgeWeekly }, 40);
    for (const line of lines40) expect(cells(line)).toBeLessThanOrEqual(40);
  });
});
