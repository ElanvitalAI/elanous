// 🅢 70차 — 발사 전 검사 «둘»을 한 로직 안으로 (대표 지시 2026-08-11).
//
// ⛔ 왜 이 파일이 있나: `MANUAL-goal-authoring-method` §0 의 발사 절차는 사람이 «네 명령»을 차례로
//   치는 것이었다 — ⑴저작 ⑵열린 PR 검사 ⑶도는 런 검사 ⑷발사. 그런데 ⑵⑶ 은 순수 «전제 검사»라
//   사람의 판단이 필요한 자리가 «하나»뿐이다: 무언가 걸렸을 때 멈출 것인가.
//   대표: *"하나의 로직 안에서 모두 소화하면 되잖아요"* ⇒ 이 모듈이 그 판정을 담고, CLI 가 그것을 부른다.
//
// ⛔ 설계 원칙 넷 (이 저장소가 이미 지불한 값 · ⭐ ①은 리뷰가 «내 코드에서» 잡아 준 것이다)
//   ① ***「잴 것이 없었다」를 「통과」로 만들지 않는다*** — 대상 경로가 0이면 그것 자체가 막는 사유다
//      (= `METHOD v32` 를 이 코드가 스스로 밟았다: 모집단 0인데 「위반 0」으로 통과했다).
//   ② ***부재와 미지를 같은 값으로 두지 않는다*** — 조회 실패는 `unknown`, 상한에 닿으면 `truncated`.
//      그리고 «읽지 못해 건너뛴 런의 수»를 세어 산출에 싣는다(조용히 건너뛰지 않는다).
//   ③ ***임계는 «보이게» 둔다*** — 「도는 런」은 나이로 갈리는데 매뉴얼이 *"임계는 없다"* 라 못 박았다.
//   ④ ***막을 때는 이름을 댄다*** — 「전제 위반」 대신 PR 번호·runId·경로.
//   ⑤ ***draft 는 «차단»이 아니라 «경고»다***(대표 지시 2026-08-11). 📏 🅣 실측: 이 검사가 막은 5건이
//      «전부» draft 였고 열린 33건 중 ready 는 셋뿐이었다 ⇒ 「사람 판단 대기」 더미가 «능동 차단기»가 됐다.
//      ⛔ 그래도 관측·산출에는 «그대로» 남긴다 — 「지나갔다」와 「없었다」는 다른 값이다.

import { execFileSync } from 'node:child_process';
import { closeSync, existsSync, lstatSync, openSync, readSync, statSync } from 'node:fs';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { classifyTracedPathToken, linesOutsideFencedCode, parseGoalType } from '../self-implement/goal-author.js';
import { declaredNewFilePaths } from '../self-implement/goal-new-paths.js';
import { resolveLogTargets } from '../cli/logs-cli.js';
import { debug } from '../debug/log.js';
import { siblingTestPath, normalizePreexistingFailureObservedAt, normalizePreexistingFailureRecords, emitAskMarkerObservation, emittedAskMarkerObservations, setAskMarkerObserver } from './launch-preflight-text.js';
import type { AskTargetPathHintRejection, AskMarkerObservation, LaunchPreflightBlocker, LaunchPreflightResult, LiveRunOverlapPath, PreflightAxisStatus, PreflightCompletedRunsQuery, PreflightInterruptedRunsQuery, PreflightInterruptedRunsStatus, PreflightPreexistingFailuresStatus, PreflightPreexistingFailureRecord, PreflightUnreadableTarget } from './launch-preflight-text.js';
setAskMarkerObserver((observation) => debug.log('harness.preflight', 'ask-markers', observation));
export { siblingTestPath, normalizePreexistingFailureObservedAt, interruptedRunObservationFailureCount, renderRepeatedInterruptionReasonNotice, renderLaunchPreflight, parseAskTargetPathHintsResult, parseAskTargetPathHints } from './launch-preflight-text.js';
export type { AskTargetPathHintRejectionReason, AskTargetPathHintRejection, AskTargetPathHintsParseResult, AskMarkerObservation, LaunchPreflightResult, LaunchPreflightPhase, LaunchPreflightBlocker, LiveRunOverlapPath, PreflightAxisStatus, PreflightPreexistingFailureRecord, PreflightPreexistingFailuresStatus, PreflightUnreadableTarget, PreflightInterruptedRunObservationFailures, PreflightInterruptedRunsStatus, PreflightCompletedRun, PreflightCompletedRunsQuery, PreflightInterruptedRun, PreflightInterruptedRunsQuery } from './launch-preflight-text.js';

import { prRebuildLaunchCommit } from '../autopilot/runner.js';
import { gitAt } from '../git-fs/smart-run.js';
import { plannedSelfImplBranch } from '../harness/worktree-branch-prefix.js';
import { LogStore } from '../mss/logging/log-store.js';
import { loadSelfDevRun, selfDevRunsDir } from './run-store.js';
import type { DevAuthorInput } from './dev-cli.js';
import { isTerminatedUnfinishedLifecycle, loadRunLedger, type UnfinishedRunLifecycle } from '../self-implement/run-ledger.js';
import { queryRunningRuns, type RunningRunsResult } from '../self-implement/running-runs.js';
import { findSiblingPrs } from '../cli/pr-lineage.js';
import { findPremiseMockedBySignal } from '../../scripts/goal-premise-mocked-by-signal.js';
import { functionExits } from '../../scripts/goal-invariant-function-exits.js';
import { ASK_MARKER_REPOSITORY_ROOT, formatAxis, formatAxisObservations, inspectAskMarkers, inspectAskMarkersInRoot, inspectConsumerPathWarning, inspectConsumerPathWarningInRoot, inspectUnpressedDecisionSignals } from '../../scripts/ask-marker-check.js';

/** 작업 트리 안의 경로를 Git 읽기로 확인한 한 축. */
export type { WorktreePathTouchAxis, WorktreePathTouchObservation } from './launch-preflight-text.js';
import type { WorktreePathTouchAxis, WorktreePathTouchObservation } from './launch-preflight-text.js';

export function combineWorktreePathTouchAxes(uncommitted: WorktreePathTouchAxis, committed: WorktreePathTouchAxis): WorktreePathTouchObservation['state'] {
  if (uncommitted === 'touched' || committed === 'touched') return 'touched';
  if (uncommitted === 'unreadable' || committed === 'unreadable') return 'unreadable';
  return 'untouched';
}

/** `git status`와 merge-base 이후 diff를 읽기만 해 경로별 실제 변경을 관측한다. */
export function observeWorktreePathTouches(run: PreflightUnfinishedRun, paths: readonly string[]): Readonly<Record<string, WorktreePathTouchObservation>> {
  if (!run.worktreePath) {
    return Object.fromEntries(paths.map((path) => [path, { state: 'worktree-unknown' as const, uncommitted: null, committed: null }]));
  }
  let mergeBase: string | null = null;
  // Our own `main` can stand still for days (12-24: 4,436 commits), and then every landed change looks like this run's. `origin/main` moves with each fetch.
  for (const main of ['refs/remotes/origin/main', 'main']) try {
    // git-spawn-allow: Reads the run worktree merge-base and does not modify repository state.
    mergeBase ??= execFileSync('git', ['-C', run.worktreePath, 'merge-base', 'HEAD', main], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() || null;
  } catch { /* no such ref: the next one · none = the committed axis records unreadable below */ }
  return Object.fromEntries(paths.map((path) => {
    let uncommitted: WorktreePathTouchAxis;
    try {
      // git-spawn-allow: Reads porcelain status for one path in the run worktree and does not modify repository state.
      const output = execFileSync('git', ['-C', run.worktreePath!, 'status', '--porcelain', '--', path], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
      uncommitted = output === '' ? 'untouched' : 'touched';
    } catch { uncommitted = 'unreadable'; }
    let committed: WorktreePathTouchAxis;
    if (!mergeBase) committed = 'unreadable';
    else try {
      // git-spawn-allow: Reads path-limited changes from merge-base to HEAD and does not modify repository state.
      const output = execFileSync('git', ['-C', run.worktreePath!, 'diff', '--name-only', mergeBase, 'HEAD', '--', path], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
      committed = output === '' ? 'untouched' : 'touched';
    } catch { committed = 'unreadable'; }
    return [path, { state: combineWorktreePathTouchAxes(uncommitted, committed), uncommitted, committed }];
  }));
}


/** 「최근 N일 안에 «종료»된 것」만 센다 — ⛔ `checked` 와 `truncated` 가 «같은 창»을 쓰게 한 자리다.
 *  창을 한쪽에만 걸면 「최근 수」라 부르면서 전 기간을 세게 된다(2026-09-01 리뷰가 짚었다).
 *  ⛔ 종료 시각을 못 읽은 런은 «세지 않는다» — 「모른다」를 「최근이다」로 바꾸지 않는다. */
function countWithinRecentWindow(
  runs: readonly { readonly terminatedAtMs?: number }[],
  nowMs: number,
  windowDays: number,
): number {
  const windowMs = windowDays * 24 * 60 * 60_000;
  return runs.filter((run) => {
    const at = run.terminatedAtMs;
    if (at === undefined || !Number.isFinite(at)) return false;
    const age = nowMs - at;
    return age >= 0 && age <= windowMs;
  }).length;
}


/** gate-baseline 사람용 노트에서 preexisting 테스트 파일만 보수적으로 뽑는다. */
export function parsePreexistingFailureTestFiles(note: string): readonly string[] {
  return [...new Set([...note.matchAll(/^- preexisting:\s+(.+?\.(?:[cm]?[jt]sx?))\s+>/gmi)].map((match) => match[1]!))];
}


/** 짝 테스트 파일에서 읽은 두 독립 측정값. `unknown`은 0과 구별되는 측정 불가다. */
export interface PairedTestMeasurement {
  readonly toEqualArrayOpenings: PreflightAxisStatus;
  readonly symbolOccurrences: PreflightAxisStatus;
}

/** 경로에 대응하는 파일 내용을 읽는다. `null`은 파일이 없거나 읽을 수 없음을 뜻한다. */
export type ReadPairedTestFile = (path: string) => string | null;

/** 소스의 짝 테스트를 읽어 배열 `toEqual` 비교와 선택 심볼의 등장 횟수를 독립적으로 잰다. */
function escapeRegExpLiteral(value: string): string {
  return value.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&');
}

export function measurePairedTestFile(path: string, symbolName: string | null | undefined, readFile: ReadPairedTestFile): PairedTestMeasurement {
  const testPath = siblingTestPath(path);
  const contents = testPath === null ? null : readFile(testPath);
  const unavailable = (reason: string): PreflightAxisStatus => ({ state: 'unknown', reason });
  if (contents === null) {
    return {
      toEqualArrayOpenings: unavailable(testPath === null ? 'source path has no sibling test path' : 'sibling test file is unavailable'),
      symbolOccurrences: unavailable(testPath === null ? 'source path has no sibling test path' : 'sibling test file is unavailable'),
    };
  }
  return {
    toEqualArrayOpenings: { state: 'checked', count: (contents.match(/\.toEqual\(\s*\[/g) ?? []).length },
    symbolOccurrences: symbolName === undefined || symbolName === null || symbolName === ''
      ? unavailable('symbol name is unavailable')
      : { state: 'checked', count: (contents.match(new RegExp(`(?<![$_\\p{ID_Continue}\\u200C\\u200D])${escapeRegExpLiteral(symbolName)}(?![$_\\p{ID_Continue}\\u200C\\u200D])`, 'gu')) ?? []).length },
  };
}

function preexistingFailureObservationTimeMs(observedAt: string | null): number | null {
  if (observedAt === null) return null;
  const parsed = Date.parse(observedAt);
  return Number.isFinite(parsed) ? parsed : null;
}

function preexistingFailureBaselineFiles(data: unknown): readonly string[] {
  if (!data || typeof data !== 'object') return [];
  const baselineFiles = (data as { baselineFiles?: unknown }).baselineFiles;
  return Array.isArray(baselineFiles) ? baselineFiles.filter((file): file is string => typeof file === 'string' && file !== '') : [];
}

function preexistingFailureSlices(data: unknown): readonly { attribution?: unknown; file?: unknown }[] {
  if (!data || typeof data !== 'object') return [];
  const failures = (data as { failures?: unknown }).failures;
  return Array.isArray(failures) ? failures as Array<{ attribution?: unknown; file?: unknown }> : [];
}

export function preexistingFailureRecordsFromGateObservations(observations: readonly unknown[]): readonly PreflightPreexistingFailureRecord[] {
  const byFile = new Map<string, PreflightPreexistingFailureRecord>();
  const preexistingAtMsByFile = new Map<string, number>();
  const latestRunByFile = new Map<string, { readonly observedAtMs: number; readonly failed: boolean }>();

  for (const data of observations) {
    const observedAt = data && typeof data === 'object'
      ? normalizePreexistingFailureObservedAt((data as { observedAt?: unknown }).observedAt)
      : null;
    const observedAtMs = preexistingFailureObservationTimeMs(observedAt);
    const failures = preexistingFailureSlices(data);
    const failureFiles = new Set(failures.flatMap((failure) => typeof failure.file === 'string' && failure.file !== ''
      ? [failure.file]
      : []));
    const preexistingFiles = new Set(failures.flatMap((failure) => failure.attribution === 'preexisting' && typeof failure.file === 'string' && failure.file !== ''
      ? [failure.file]
      : []));

    for (const file of preexistingFiles) {
      const previous = preexistingAtMsByFile.get(file);
      if (observedAtMs !== null && (previous === undefined || observedAtMs > previous)) {
        preexistingAtMsByFile.set(file, observedAtMs);
        byFile.set(file, { file, observedAt });
      } else if (!byFile.has(file)) {
        byFile.set(file, { file, observedAt });
      }
    }

    if (observedAtMs === null) continue;
    for (const file of preexistingFailureBaselineFiles(data)) {
      const previous = latestRunByFile.get(file);
      if (previous !== undefined && previous.observedAtMs > observedAtMs) continue;
      latestRunByFile.set(file, { observedAtMs, failed: failureFiles.has(file) });
    }
  }

  return [...byFile.values()].filter((record) => {
    const preexistingAtMs = preexistingAtMsByFile.get(record.file);
    const latestRun = latestRunByFile.get(record.file);
    return preexistingAtMs === undefined || latestRun === undefined || latestRun.observedAtMs <= preexistingAtMs || latestRun.failed;
  }).map((record) => {
    const preexistingAtMs = preexistingAtMsByFile.get(record.file);
    const latestRun = latestRunByFile.get(record.file);
    return {
      ...record,
      reconfirmed: preexistingAtMs === undefined
        ? null
        : latestRun !== undefined && latestRun.observedAtMs > preexistingAtMs,
    };
  });
}

export function preexistingFailureTestFilesFromGateObservations(observations: readonly unknown[]): readonly string[] {
  return preexistingFailureRecordsFromGateObservations(observations).map(({ file }) => file);
}

const PREEXISTING_FAILURE_OBSERVATION_LIMIT = 1_000;

/** 모든 로그 우주의 gate 관측에서 preexisting 실패 파일을 읽는다. DB마다 상한보다 하나 더 읽어 절단을 보존한다. */
export function listPreexistingFailureTestFiles(targetsOverride?: readonly { readonly dbPath: string }[]): PreflightPreexistingFailuresStatus {
  const resolved = targetsOverride ? { targets: targetsOverride, error: undefined } : resolveLogTargets({ all: true, includeTest: true });
  if (resolved.error) throw new Error(resolved.error);
  const observations: unknown[] = [];
  let truncated = false;
  const unreadableTargets: PreflightUnreadableTarget[] = [];
  let readableCount = 0;
  for (const target of resolved.targets) {
    // ⛔ 「파일이 없다」와 「있는데 못 연다」는 다른 값 — 앞의 것은 실패가 아니므로 세지 않는다.
    if (!existsSync(target.dbPath)) continue;
    let store: LogStore | undefined;
    try {
      store = new LogStore(target.dbPath, { readonly: true });
      const rows = store.query({
        exactCategories: ['self-implement'], events: ['gate.baseline'], limit: PREEXISTING_FAILURE_OBSERVATION_LIMIT + 1,
      });
      if (rows.length > PREEXISTING_FAILURE_OBSERVATION_LIMIT) truncated = true;
      for (const row of rows.slice(0, PREEXISTING_FAILURE_OBSERVATION_LIMIT)) {
        const data = typeof row.data === 'string' ? JSON.parse(row.data) : row.data;
        observations.push(data && typeof data === 'object' ? { ...data, observedAt: row.ts } : data);
      }
      readableCount += 1;
    } catch (error) {
      // ⛔ 한 우주의 실패를 «그 우주에만» 가둔다 — 하나 때문에 나머지를 버리지 않는다.
      unreadableTargets.push({ dbPath: target.dbPath, reason: error instanceof Error ? error.message.split('\n')[0]! : String(error) });
    } finally {
      store?.close();
    }
  }
  // ⛔ 하나도 못 읽었으면 여전히 «모른다» — 「읽은 게 0건」으로 접지 않는다.
  if (readableCount === 0 && unreadableTargets.length > 0) {
    return {
      state: 'unreadable',
      reason: `gate preexisting 실패 기록 조회 실패: 로그 우주 ${unreadableTargets.length}개를 «하나도» 못 읽었다 — ${unreadableTargets[0]!.reason}`,
    };
  }
  const records = preexistingFailureRecordsFromGateObservations(observations);
  const files = records.map(({ file }) => file);
  const unreadable = unreadableTargets.length > 0 ? { unreadableTargets } : {};
  return truncated
    ? { state: 'truncated', files, records, limit: PREEXISTING_FAILURE_OBSERVATION_LIMIT, ...unreadable }
    : { state: 'checked', files, records, ...unreadable };
}


export interface PreflightOpenPr {
  readonly number: number;
  readonly title: string;
  readonly files: readonly { readonly path: string }[];
  /** ⛔ draft 는 «차단»이 아니라 «경고»다(대표 지시 2026-08-11) — 근거는 이 파일 머리말 ⑤. */
  readonly isDraft?: boolean;
  /** 열린 PR 의 head 브랜치. 옛 호출자는 안 주므로 선택이다. */
  readonly headRefName?: string;
}

export interface PreflightUnfinishedRun {
  readonly runId: string;
  /** 배열이거나, 못 읽었을 때의 사유 문자열(`goal-document-not-found` 등). */
  readonly plannedPaths: readonly string[] | string;
  readonly lastActivityAgeMs?: number | null;
  /** 원장이 판별한 수명주기. 없으면 기존 나이 기반 판정을 유지한다. */
  readonly lifecycle?: UnfinishedRunLifecycle;
  /** 연합 원장이 이 런을 읽은 물리 디렉터리. 없으면 추정하지 않는다. */
  readonly ledgerDirectory?: string;
  /** 도는 런의 작업 트리. 없으면 실제 변경 관측도 `worktree-unknown`으로 남긴다. */
  readonly worktreePath?: string;
  /** 외부 진입이 읽어 채운 경로별 실제 변경 관측. */
  readonly worktreePathTouches?: Readonly<Record<string, WorktreePathTouchObservation>>;
}

export interface LaunchPreflightInput {
  readonly paths: readonly string[];
  /** 상대 선언 경로를 해석할 선택적 대상 저장소 뿌리. 생략하면 호출 프로세스 cwd 기준을 보존한다. */
  readonly declaredPathsRoot?: string;
  /** null = 조회 실패(⛔ 「열린 PR 없음」이 아니다). */
  readonly openPrs: readonly PreflightOpenPr[] | null;
  /** 조회에 쓴 상한. 결과 수가 이 값이면 «잘린 것»으로 본다. */
  readonly openPrsLimit?: number;
  /** null = 조회 실패. */
  readonly unfinishedRuns: readonly PreflightUnfinishedRun[] | null;
  /** null = 조회 실패. 이미 완료된 런은 live-run 경고와 독립적으로 관측한다. */
  readonly completedRuns?: PreflightCompletedRunsQuery | null;
  readonly completedRunsUnknownReason?: string;
  /** null = 조회 실패. 이미 종료된 중단 런은 live-run 경고와 독립적으로 관측한다. */
  readonly interruptedRuns?: PreflightInterruptedRunsQuery | null;
  readonly interruptedRunsUnknownReason?: string;
  /** prior incomplete-run observation clock. Defaults to Date.now for production and is injectable for deterministic tests. */
  readonly nowMs?: number;
  /** 이 나이보다 «어린» 런만 「도는 중」으로 본다. 기본은 호출자가 정한다. */
  readonly liveRunWindowMs: number;
  readonly openPrsUnknownReason?: string;
  readonly unfinishedRunsUnknownReason?: string;
  /** 경로별 최근 변경 건수. null = Git 조회 실패(⛔ 「최근 변경 없음」이 아니다). */
  readonly recentChanges?: Readonly<Record<string, number>> | null;
  /** 골 문서의 원시 규율 관측. null은 문서를 읽지 못했거나 자가 던졌음을 뜻한다. */
  readonly premiseMockedBySignal?: number | null;
  /** 골 문서의 원시 규율 관측. null은 문서를 읽지 못했거나 자가 던졌음을 뜻한다. */
  readonly invariantFunctionExits?: number | null;
  readonly goalRulersUnknownReason?: string;
  /** 최근 변경 조회 기간(일). */
  readonly recentChangeWindowDays?: number;
  /** gate 관측 기록의 상태. 생략은 조회하지 못함이며 기록 없음으로 정규화하지 않는다. */
  readonly preexistingFailures?: PreflightPreexistingFailuresStatus;
  /** @deprecated `preexistingFailures`로 상태를 보존하는 새 호출자를 사용한다. */
  readonly preexistingFailureTestFiles?: readonly string[] | null;
  readonly preexistingFailuresUnknownReason?: string;
  readonly recentChangesUnknownReason?: string;
  /** ⭐ 사람이 ask 에 «댄» 대상 경로. 주면 충돌 문면이 경로마다 「대상/근거」를 «말한다».
   *  ⛔ 미주입·빈 배열이면 그 표시를 «안 붙인다»(지어내지 않는다). 판정 자체는 이 값과 «무관»하다. */
  readonly askTargetPaths?: readonly string[];
  /** 대상 경로 라벨이 «있는데» 거부된 조각. 0건 막음 문면이 그 이유를 말하게 한다(판정은 안 바꾼다). */
  readonly askTargetPathRejections?: readonly AskTargetPathHintRejection[];
  /** AUTO-TARGET: machine-suggested target paths dropped because the goal is NOT-GROUNDED (no persistent evidence).
   *  Non-empty = the goal is a scope card and must not launch an implementation. */
  readonly notGroundedDroppedTargetPaths?: readonly string[];
  /** ask 원문 경로. 있으면 ask-outside-path 경고만 이 목록과 최종 대상을 비교한다. */
  readonly askOutsidePathHints?: readonly string[];
  /** 이번에 쏠 골의 브랜치 이름. 없으면 형제 PR 축의 경고를 내지 않는다. */
  readonly plannedBranch?: string;
  /** 이미 계산한 ask 마커 판정. 판정 내용은 이 함수가 바꾸지 않는다. */
  readonly askMarkerObservation?: AskMarkerObservation;
}

/** 발사 전 전제 검사 — 순수 함수. I/O 는 호출자가 하고 여기서는 «판정»만 한다. */

/** AUTO-TARGET: blocker name for a NOT-GROUNDED goal whose only target paths were machine-suggested (a scope card). */
export const NOT_GROUNDED_SCOPE_CARD_BLOCKER = '(NOT-GROUNDED 범위 카드)';

/** CARD-TARGET-PATHS 가 읽기 전용으로 제공하는 같은-경로 카드 맥락. */
export interface SiblingContextCard {
  readonly cardId: string;
  readonly runId?: string;
  readonly overlapPaths: readonly string[];
}

function siblingContextPaths(result: LaunchPreflightResult, warning: LaunchPreflightBlocker): readonly string[] {
  return warning.overlapPaths?.map(({ path }) => path)
    ?? result.paths.filter((path) => warning.detail.includes(path));
}

function siblingContextAxis(
  label: string,
  status: PreflightAxisStatus,
  entries: readonly string[],
): string {
  if (status.state === 'unknown') return `[sibling-context] ${label}: 못 쟀다 (${status.reason})`;
  if (entries.length === 0) return `[sibling-context] ${label}: 없음`;
  const partial = status.state === 'truncated' ? ` · 부분 측정(상한 ${status.limit})` : '';
  return `[sibling-context] ${label}: ${entries.join(' · ')}${partial}`;
}

/** 같은 대상 경로의 비차단 형제 관측을 골 문서 머리에 넣을 정확히 세 줄로 렌더한다. */
export function renderSiblingContextLines(
  result: LaunchPreflightResult,
  cards: readonly SiblingContextCard[] = [],
): readonly [string, string, string] {
  const liveRuns = result.warnings
    .filter((warning) => warning.kind === 'live-run')
    .map((warning) => {
      const paths = siblingContextPaths(result, warning);
      const cardIds = cards
        .filter((card) => card.runId === warning.name && card.overlapPaths.some((path) => paths.includes(path)))
        .map((card) => card.cardId);
      return [warning.name, ...cardIds.map((cardId) => `카드 ${cardId}`), ...paths].join(' · ');
    });
  const openPrs = result.warnings
    .filter((warning) => warning.kind === 'open-pr' || warning.kind === 'sibling-pr')
    .map((warning) => {
      const draft = /\bdraft\b|초안/u.test(warning.detail) ? ' (draft)' : '';
      const paths = siblingContextPaths(result, warning);
      return `${warning.name}${draft}${paths.length > 0 ? ` · ${paths.join(', ')}` : ''}`;
    });
  const recentLanded = result.warnings
    .filter((warning) => warning.kind === 'recent-change' && result.paths.includes(warning.name))
    .map((warning) => {
      const count = /최근 \d+일 안에 (\d+)건 변경됨/u.exec(warning.detail)?.[1];
      return `sha·PR 미상 · ${warning.name}${count === undefined ? '' : ` ${count}건`}`;
    });

  return [
    siblingContextAxis('같은 경로 도는 런', result.liveRuns, liveRuns),
    siblingContextAxis('같은 경로 열린 PR', result.openPrs, openPrs),
    siblingContextAxis(`같은 경로 최근 ${result.recentChangeWindowDays}일 착지`, result.recentChanges, recentLanded),
  ];
}

/** Rebuilds inspect their queued baseline even if the working files have changed. */
function rebuildTreeEntry(root: string | undefined): ((path: string) => string | undefined) | undefined {
  const commit = root && prRebuildLaunchCommit(root);
  if (!root || !commit) return undefined;
  const git = gitAt(root);
  return path => {
    const repoPath = relative(root, resolve(root, path));
    if (!repoPath || repoPath === '..' || repoPath.startsWith(`..${sep}`) || isAbsolute(repoPath)) return undefined;
    const entry = git(['cat-file', '-t', `${commit}:${repoPath}`]);
    return entry.status === 0 ? entry.stdout.trim() : undefined;
  };
}

export function evaluateLaunchPreflight(input: LaunchPreflightInput): LaunchPreflightResult {
  const paths = [...new Set(input.paths.filter((path) => path.trim().length > 0))];
  const blockers: LaunchPreflightBlocker[] = [];
  const warnings: LaunchPreflightBlocker[] = [];

  // AUTO-TARGET (10-08 canary · TSC-HEAP): a NOT-GROUNDED goal whose only target paths came from the
  //   harness candidate search is a scope card — refuse it with that reason, not the generic «no label» text.
  const notGroundedDropped = input.notGroundedDroppedTargetPaths ?? [];
  const notGroundedDetail = notGroundedDropped.length > 0
    ? `골이 NOT-GROUNDED(영속 근거 0)라 하니스 후보 검색이 넣은 대상 경로 ${notGroundedDropped.length}개(${notGroundedDropped.slice(0, 3).join(' · ')}${notGroundedDropped.length > 3 ? ' …' : ''})를 대상으로 쓰지 않는다 — 범위 카드: 구현 발사 대상이 아니다 · ask 첫 줄에 사람이 「대상 경로: <파일>」을 적거나 접지 근거를 복구한 뒤 다시 저작`
    : undefined;
  if (notGroundedDetail !== undefined && paths.length > 0) {
    blockers.push({ kind: 'no-target-paths', name: NOT_GROUNDED_SCOPE_CARD_BLOCKER, detail: notGroundedDetail });
  }
  // ① 모집단이 0이면 «통과»가 아니라 «막는 사유»다(METHOD v32 를 이 코드에도 적용).
  if (paths.length === 0) {
    blockers.push({
      kind: 'no-target-paths',
      name: notGroundedDetail !== undefined ? NOT_GROUNDED_SCOPE_CARD_BLOCKER : '(대상 경로 0)',
      // ⛔ 2026-09-23 — 라벨이 «있는데» 조각이 거부된 경우를 「라벨을 넣어라」로 뭉개면 「거부됐다」를 「없다」로 읽게 된다
      //   (실측: `대상 경로: README.md — 설명…` 한 줄 → has-whitespace 로 통째 거부 · 문면은 「넣어라」뿐이었다).
      detail: notGroundedDetail !== undefined ? notGroundedDetail : (input.askTargetPathRejections?.length
        ? `대상 경로 라벨은 있는데 조각 ${input.askTargetPathRejections.length}개가 거부됐다: ${input.askTargetPathRejections.slice(0, 3).map((r) => `「${r.fragment.length > 40 ? `${r.fragment.slice(0, 40)}…` : r.fragment}」(${r.reason})`).join(' · ')} — 그 줄에는 «경로만» 둔다(설명은 다음 줄)`
        : '골에서 대상 경로를 하나도 못 뽑았다 — ask 첫 줄에 「대상 경로: <파일> · <파일>」을 넣어라')
        + ' — 이 상태의 「위반 0」은 「검사했다」가 아니다 — elanous self author --inspect-target-paths "<문면>"',
    });
  }

  const openPrs: PreflightAxisStatus = input.openPrs === null
    ? { state: 'unknown', reason: input.openPrsUnknownReason ?? 'open PR 조회 실패' }
    : typeof input.openPrsLimit === 'number' && input.openPrs.length >= input.openPrsLimit
      ? { state: 'truncated', count: input.openPrs.length, limit: input.openPrsLimit }
      : { state: 'checked', count: input.openPrs.length };
  // 조회가 잘렸다는 사실은 보존하되, 이 축은 병합 때 해결할 충돌 가능성이므로 발사를 막지 않는다.
  if (openPrs.state === 'truncated') {
    warnings.push({
      kind: 'open-pr',
      name: `(열린 PR 조회 상한 ${openPrs.limit})`,
      detail: `조회가 상한에 닿아 그 뒤를 «못 봤다» — 이 상태의 「충돌 없음」은 검사 결과가 아니다`,
    });
  }
  if (input.openPrs !== null && paths.length > 0) {
    for (const pr of input.openPrs) {
      const hit = pr.files.map((file) => file.path).filter((path) => paths.includes(path));
      if (hit.length === 0) continue;
      const entry = {
        kind: 'open-pr' as const,
        name: `#${pr.number}`,
        detail: `${pr.isDraft ? 'draft PR' : '열린 PR'} 이 같은 파일을 연다: ${hit.join(', ')} — ${pr.title}`,
        ...(pr.isDraft ? { draftPaths: hit } : {}),
      };
      // 열린 PR 겹침은 draft 여부와 무관하게 병합 때 충돌이 드러나는 경고로 남긴다.
      warnings.push(entry);
    }
  }
  const plannedBranch = input.plannedBranch?.trim() ?? '';
  if (plannedBranch.length > 0 && input.openPrs !== null) {
    const siblings = findSiblingPrs(
      plannedBranch,
      input.openPrs.flatMap((pr) => {
        const headRefName = pr.headRefName?.trim() ?? '';
        return headRefName.length > 0 ? [{ number: pr.number, headRefName }] : [];
      }),
    );
    if (siblings.length > 0) {
      const named = siblings.map((pr) => `#${pr.number} ${pr.headRefName}`).join(', ');
      const inspectCommand = `bun bin/elanous.mjs gh pr view ${siblings[0]!.number}`;
      warnings.push({
        kind: 'sibling-pr',
        name: siblings.map((pr) => `#${pr.number}`).join(' '),
        detail: `같은 골의 다른 시도가 이미 열려 있다: ${named} — 확인: ${inspectCommand}`,
      });
    }
  }

  const completedRuns: PreflightInterruptedRunsStatus = input.completedRuns === null
    ? { state: 'unknown', reason: input.completedRunsUnknownReason ?? '완료 런 조회 실패' }
    : input.completedRuns === undefined
      ? { state: 'unknown', reason: '완료 런 조회기가 배선되지 않았다' }
      : (() => {
        const { entries, unreadableRuns, missingGoalDocuments, limit } = input.completedRuns;
        if (input.completedRuns.truncated === true && typeof limit !== 'number') {
          return { state: 'unknown' as const, reason: '완료 런 조회 상한 메타데이터가 불완전하다' };
        }
        const truncated = input.completedRuns.truncated === true || (typeof limit === 'number' && entries.length >= limit);
        const missing = missingGoalDocuments !== undefined && missingGoalDocuments > 0 ? { missingGoalDocuments } : {};
        if (unreadableRuns > 0 || missingGoalDocuments) {
          return {
            state: 'unreadableRuns' as const,
            count: entries.length,
            unreadableRuns,
            ...missing,
            ...(truncated ? { truncated: true as const, limit } : {}),
          };
        }
        return truncated
          ? { state: 'truncated' as const, count: entries.length, limit: limit! }
          : { state: 'checked' as const, count: entries.length };
      })();
  const completedRunMatches = input.completedRuns?.entries
    .filter((run) => run.plannedPaths.some((path) => paths.includes(path)))
    .map((run) => ({ ...run, plannedPaths: run.plannedPaths.filter((path) => paths.includes(path)) }))
    .sort((left, right) => left.ledgerDirectory.localeCompare(right.ledgerDirectory) || left.runId.localeCompare(right.runId))
    ?? [];

  const interruptedRuns: PreflightInterruptedRunsStatus = input.interruptedRuns === null
    ? { state: 'unknown', reason: input.interruptedRunsUnknownReason ?? '중단 런 조회 실패' }
    : input.interruptedRuns === undefined
      ? { state: 'unknown', reason: '중단 런 조회기가 배선되지 않았다' }
      : (() => {
        const { entries, unreadableRuns, observationFailures, limit } = input.interruptedRuns;
        const truncated = typeof limit === 'number' && entries.length >= limit;
        const missingGoalDocuments = observationFailures?.unreadableOrMissingGoalDocuments ?? 0;
        if (unreadableRuns > 0 || missingGoalDocuments > 0) {
          return {
            state: 'unreadableRuns' as const,
            count: entries.length,
            unreadableRuns,
            ...(missingGoalDocuments > 0 ? { missingGoalDocuments } : {}),
            ...(observationFailures === undefined ? {} : { observationFailures }),
            ...(truncated ? { truncated: true as const, limit } : {}),
          };
        }
        return truncated
          ? { state: 'truncated' as const, count: entries.length, limit: limit! }
          : { state: 'checked' as const, count: entries.length };
      })();
  const interruptedRunMatches = input.interruptedRuns?.entries
    .filter((run) => run.plannedPaths.some((path) => paths.includes(path)))
    .map((run) => ({ ...run, plannedPaths: run.plannedPaths.filter((path) => paths.includes(path)) }))
    .sort((left, right) => left.ledgerDirectory.localeCompare(right.ledgerDirectory) || left.runId.localeCompare(right.runId))
    ?? [];

  const priorIncompleteRunWindowDays = 30;
  const priorIncompleteRuns: PreflightAxisStatus = input.interruptedRuns === undefined || input.interruptedRuns === null
    ? { state: 'unknown', reason: input.interruptedRunsUnknownReason ?? '중단 런 조회 실패' }
    : input.interruptedRuns.unreadableRuns > 0
      ? { state: 'unknown', reason: `${input.interruptedRuns.unreadableRuns}건 원장 판독 불가` }
      : interruptedRuns.state === 'truncated'
        // ⛔ 잘려도 「최근 30일」 계약은 그대로다 — 창을 «안 걸고» 세면 옛 런·종료 시각 없는 런이
        //    섞여 「최근 수」가 아닌 것을 「최근 수」라 부르게 된다(리뷰가 짚은 자리).
        //    ⇒ 잘린 조회에서도 «같은 창·같은 유효성»을 걸고, 「잘렸다」는 state 로 남긴다.
        //    ⚠️ 그래서 이 count 는 «하한»이다 — 조회가 잘린 만큼 실제는 더 클 수 있다.
        ? (() => {
          // ⛔ 시계가 못 읽히면 «모든 항목이 창 밖»으로 떨어져 `count: 0` 이 «사실처럼» 나온다.
          //    「0」과 「못 셌음」을 다른 값으로 — checked 분기와 «같은 규율»이다.
          const nowMs = input.nowMs ?? Date.now();
          if (!Number.isFinite(nowMs)) return { state: 'unknown' as const, reason: '관측 시각 판독 불가' };
          return { state: 'truncated' as const, count: countWithinRecentWindow(interruptedRunMatches, nowMs, priorIncompleteRunWindowDays), limit: interruptedRuns.limit };
        })()
        : (() => {
          const nowMs = input.nowMs ?? Date.now();
          // ⛔ 두 사유를 «한 이름»에 접지 않는다 — 시계가 나쁜 것과 런 기록이 나쁜 것은 고칠 곳이 다르다.
          if (!Number.isFinite(nowMs)) return { state: 'unknown' as const, reason: '관측 시각 판독 불가' };
          if (interruptedRunMatches.some((run) => !Number.isFinite(run.terminatedAtMs))) {
            return { state: 'unknown' as const, reason: '중단 런 종료 시각 판독 불가' };
          }
          return { state: 'checked' as const, count: countWithinRecentWindow(interruptedRunMatches, nowMs, priorIncompleteRunWindowDays) };
        })();

  const askOutsidePathHints = input.askOutsidePathHints ?? input.askTargetPaths;
  const askTargets = new Set(askOutsidePathHints ?? []);
  const askOutsidePaths = askOutsidePathHints === undefined
    ? []
    : paths.filter((path) => !askTargets.has(path));
  if (askOutsidePaths.length > 0) {
    const band = askOutsidePaths.length >= 6 ? '많음' : '1개 이상';
    warnings.push({
      kind: 'ask-outside-path',
      name: `ask 에 없던 경로 ${askOutsidePaths.length}개`,
      detail: `대상에 들어왔다 (ask ${askTargets.size}개 → 대상 ${paths.length}개): ${askOutsidePaths.join(', ')} — 현재 구간 ${band}; 멈춰 볼지 판단하려면 docs/manual/MANUAL-goal-authoring-method-2026-08-03.md §7 「발견 여섯째」를 확인한다`,
    });
  }
  let unreadableRuns = 0;
  let activeUnfinishedRunCount = 0;
  let inactiveUnfinishedRunCount = 0;
  let unreadableUnfinishedRunAgeCount = 0;
  const unfinishedRunsUnknownReason = input.unfinishedRunsUnknownReason ?? '미완 런 조회 실패';
  const liveRuns: PreflightAxisStatus = input.unfinishedRuns === null
    ? { state: 'unknown', reason: unfinishedRunsUnknownReason }
    : { state: 'checked', count: input.unfinishedRuns.length };
  const activeUnfinishedRuns: PreflightAxisStatus = input.unfinishedRuns === null
    ? { state: 'unknown', reason: unfinishedRunsUnknownReason }
    : { state: 'checked', count: 0 };
  const inactiveUnfinishedRuns: PreflightAxisStatus = input.unfinishedRuns === null
    ? { state: 'unknown', reason: unfinishedRunsUnknownReason }
    : { state: 'checked', count: 0 };
  const unreadableUnfinishedRunAges: PreflightAxisStatus = input.unfinishedRuns === null
    ? { state: 'unknown', reason: unfinishedRunsUnknownReason }
    : { state: 'checked', count: 0 };
  if (input.unfinishedRuns !== null) {
    for (const run of input.unfinishedRuns) {
      if (isTerminatedUnfinishedLifecycle(run.lifecycle)) continue;
      const age = run.lastActivityAgeMs;
      if (typeof age !== 'number' || !Number.isFinite(age)) {
        unreadableUnfinishedRunAgeCount += 1;
      } else if (age < input.liveRunWindowMs) {
        activeUnfinishedRunCount += 1;
      } else {
        inactiveUnfinishedRunCount += 1;
      }
    }
  }
  const activeUnfinishedRunStatus: PreflightAxisStatus = input.unfinishedRuns === null
    ? activeUnfinishedRuns
    : { state: 'checked', count: activeUnfinishedRunCount };
  const inactiveUnfinishedRunStatus: PreflightAxisStatus = input.unfinishedRuns === null
    ? inactiveUnfinishedRuns
    : { state: 'checked', count: inactiveUnfinishedRunCount };
  const unreadableUnfinishedRunAgeStatus: PreflightAxisStatus = input.unfinishedRuns === null
    ? unreadableUnfinishedRunAges
    : { state: 'checked', count: unreadableUnfinishedRunAgeCount };
  if (input.unfinishedRuns !== null) {
    for (const run of input.unfinishedRuns) {
      // ⛔ 예정 경로를 «못 읽었으면» 그 런은 판정 대상이 아니다 — 그러나 «조용히» 넘기지 않고 센다.
      if (!Array.isArray(run.plannedPaths)) { unreadableRuns += 1; continue; }
      const hit = run.plannedPaths.filter((path) => paths.includes(path));
      if (hit.length === 0) continue;
      if (isTerminatedUnfinishedLifecycle(run.lifecycle)) continue;
      const age = run.lastActivityAgeMs;
      // ⛔ 나이가 «성한 수»가 아니면 「살아 있음」으로 치지 않는다 — NaN·음수·무한대를 그대로 믿으면
      //   0 보다 작은 나이가 임계 «안»으로 들어와 엉뚱한 런이 발사를 막는다. 대신 부분성으로 드러낸다.
      if (typeof age !== 'number' || !Number.isFinite(age) || age < 0) { unreadableRuns += 1; continue; }
      if (age > input.liveRunWindowMs) continue;
      const hasRoleInformation = input.askTargetPaths !== undefined && input.askTargetPaths.length > 0;
      const overlapPaths = hasRoleInformation || run.worktreePathTouches !== undefined
        ? hit.map((path): LiveRunOverlapPath => ({
          path,
          role: hasRoleInformation ? (askTargets.has(path) ? 'target' : 'evidence') : 'unknown',
          ...(run.worktreePathTouches?.[path] === undefined ? {} : { worktreeTouch: run.worktreePathTouches[path] }),
        }))
        : undefined;
      const allOverlapPathsAreEvidence = hasRoleInformation
        ? overlapPaths?.every(({ role }) => role === 'evidence')
        : undefined;
      const entry: LaunchPreflightBlocker = {
        kind: 'live-run',
        name: run.runId,
        // ⭐ 경로마다 「대상」인지 「근거」인지를 «말한다» — 판정은 그대로고 문면만 는다.
        detail: `도는 런이 같은 파일을 만진다: ${overlapPaths === undefined ? hit.join(', ') : overlapPaths.map(({ path, role, worktreeTouch }) => `${path}(${role === 'target' ? '대상' : role === 'evidence' ? '근거' : '역할 미상'}${worktreeTouch ? ` · 실제 ${worktreeTouch.state}` : ''})`).join(', ')} — 마지막 활동 ${Math.round(age / 1000)}초 전 · 원장 위치 ${run.ledgerDirectory ?? '(없음)'}`,
        ...(overlapPaths === undefined ? {} : { overlapPaths, ...(allOverlapPathsAreEvidence === undefined ? {} : { allOverlapPathsAreEvidence }) }),
      };
      // 라이브 런 겹침은 역할과 무관하게 발사를 막지 않는다. 경로·역할 근거는 경고로 남겨 사후 충돌을 잴 수 있게 한다.
      warnings.push(entry);
    }
  }

  const recentChangeWindowDays = input.recentChangeWindowDays ?? DEFAULT_RECENT_CHANGE_WINDOW_DAYS;
  const recentChanges: PreflightAxisStatus = input.recentChanges == null
    ? { state: 'unknown', reason: input.recentChangesUnknownReason ?? '최근 변경 조회 실패' }
    : { state: 'checked', count: Object.values(input.recentChanges).reduce((total, count) => total + count, 0) };
  const goalRulersUnknownReason = input.goalRulersUnknownReason ?? '골 문서 또는 규율 판독 불가';
  const premiseMockedBySignal: PreflightAxisStatus = input.premiseMockedBySignal == null
    ? { state: 'unknown', reason: goalRulersUnknownReason }
    : { state: 'checked', count: input.premiseMockedBySignal };
  const invariantFunctionExits: PreflightAxisStatus = input.invariantFunctionExits == null
    ? { state: 'unknown', reason: goalRulersUnknownReason }
    : { state: 'checked', count: input.invariantFunctionExits };
  if (input.recentChanges != null) {
    for (const path of paths) {
      const count = input.recentChanges[path] ?? 0;
      if (count > 0) {
        warnings.push({
          kind: 'recent-change',
          name: path,
          detail: `최근 ${recentChangeWindowDays}일 안에 ${count}건 변경됨 — 이 골이 원한 능력이 이미 있을 수 있으니 사람이 읽는다`,
        });
      }
    }
  }

  const preexistingFailures: PreflightPreexistingFailuresStatus = input.preexistingFailures
    ?? (input.preexistingFailureTestFiles === undefined
      ? { state: 'unreadable', reason: input.preexistingFailuresUnknownReason ?? 'gate preexisting 실패 기록 조회기가 배선되지 않았다' }
      : input.preexistingFailureTestFiles === null
        ? { state: 'unreadable', reason: input.preexistingFailuresUnknownReason ?? 'gate preexisting 실패 기록 조회 실패' }
        : { state: 'checked', files: input.preexistingFailureTestFiles });
  const preexistingFailureRecords = preexistingFailures.state === 'unreadable'
    ? []
    : normalizePreexistingFailureRecords(preexistingFailures);
  const preexistingFailureMatches = preexistingFailures.state === 'unreadable'
    ? []
    : preexistingFailureRecords.flatMap((record) => {
      const directlyTargeted = paths.includes(record.file);
      const reasons = [
        ...(directlyTargeted ? ['직접 지목'] : []),
        ...paths.flatMap((path) => siblingTestPath(path) === record.file ? [`소스 짝: ${path}`] : []),
      ];
      const reconfirmation = record.reconfirmed === true
        ? '그 뒤 재확인됨'
        : record.reconfirmed === false
          ? `그 뒤 재확인 없음 — bun test ${record.file} 로 직접 확인하라`
          : '그 뒤 판단 불가';
      return reasons.length === 0
        ? []
        : [{
          file: record.file,
          observedAt: record.observedAt,
          reconfirmed: record.reconfirmed,
          detail: `${record.file} (${reasons.join('; ')}${directlyTargeted ? `; ${reconfirmation}` : ''})`,
        }];
    });
  const targetPreexistingFailures = preexistingFailures.state === 'unreadable'
    ? preexistingFailures
    : { ...preexistingFailures, files: preexistingFailureMatches.map(({ file }) => file), records: preexistingFailureMatches.map(({ file, observedAt, reconfirmed }) => ({ file, observedAt, reconfirmed })) };
  if (targetPreexistingFailures.state !== 'unreadable' && targetPreexistingFailures.files.length > 0) {
    warnings.push({
      kind: 'recent-change',
      name: 'gate preexisting 실패',
      detail: `gate가 원래부터 실패하던 것으로 기록한 대상 테스트: ${preexistingFailureMatches.map(({ detail, observedAt }) => `${detail} · 관측 ${observedAt ?? '모름'}`).join(', ')} — 이 경고는 발사를 막지 않으며 사람이 읽고 판단한다`,
    });
  }
  if (targetPreexistingFailures.state === 'truncated') {
    warnings.push({
      kind: 'recent-change',
      name: `gate preexisting 실패 기록 조회 상한 ${targetPreexistingFailures.limit}`,
      detail: `gate preexisting 실패 기록 조회가 상한에 닿았다 — 이 상태의 일치 없음은 완전한 검사 결과가 아니며 발사를 막지 않는다`,
    });
  }

  const treeEntry = rebuildTreeEntry(input.declaredPathsRoot);
  const missingDeclaredPathCount = paths.filter(path => treeEntry
    ? treeEntry(path) === undefined
    : !existsSync(isAbsolute(path) || !input.declaredPathsRoot ? path : resolve(input.declaredPathsRoot, path)),
  ).length;

  const result: LaunchPreflightResult = {
    paths, missingDeclaredPathCount, blockers, warnings, openPrs, liveRuns, completedRuns, completedRunMatches, interruptedRuns, interruptedRunMatches,
    priorIncompleteRuns, priorIncompleteRunWindowDays,
    activeUnfinishedRuns: activeUnfinishedRunStatus,
    inactiveUnfinishedRuns: inactiveUnfinishedRunStatus,
    unreadableUnfinishedRunAges: unreadableUnfinishedRunAgeStatus,
    recentChanges, recentChangeWindowDays, premiseMockedBySignal, invariantFunctionExits, preexistingFailures: targetPreexistingFailures,
    unreadableRuns, liveRunWindowMs: input.liveRunWindowMs,
    runningRunsConfidenceAppendix: '',
    ...(input.askMarkerObservation === undefined ? {} : { askMarkerObservation: input.askMarkerObservation }),
    ...(input.declaredPathsRoot === undefined ? {} : { declaredPathsRoot: input.declaredPathsRoot }),
  };
  emitAskMarkerObservation(result);
  return result;
}


// 이관된 렌더 상한의 정본은 launch-preflight-text.ts 의 const SAME_PATH_RUN_INLINE_LIMIT = 5.
// 관측 근거(중앙값 128자 · 75% 1,425자)는 정본 상수의 주석에 보존한다.
// ── CLI 배선 seam ────────────────────────────────────────────────────────────
// ⛔ 왜 여기 두나: 이 판정을 CLI action 안에 두면 «배선»을 시험할 수 없다(리뷰 must-fix).
//   조회 함수를 주입으로 받아, 「저작 → 검사 → 발사 금지」와 「강제 우회」를 테스트가 문다.

export interface AskPreflightDeps {
  readonly readGoalDocument: (goalFile: string) => string;
  readonly tracedPaths: (document: string) => readonly string[];
  /** 던지면 그 축은 `unknown` 이 된다(⛔ 「없음」이 아니다). */
  readonly listOpenPrs: (limit: number) => readonly PreflightOpenPr[];
  /** 던지면 그 축은 `unknown` 이 된다. */
  readonly listUnfinishedRuns: (path?: string) => readonly PreflightUnfinishedRun[];
  /** 실제 실행 확신 판정. 기본은 테스트 우주까지 포함한 `queryRunningRuns`이며, 실패는 경고 한 줄로만 남긴다. */
  readonly queryRunningRuns?: (options: { includeTest: true; timeBudgetMs?: number }) => RunningRunsResult;
  /** 이미 완료된 런 조회. `plannedPaths`는 원장 정규화 결과라 경로 겹침 판정에 재사용한다. */
  readonly listCompletedRuns?: (limit: number, paths?: string | readonly string[]) => PreflightCompletedRunsQuery;
  /** 이미 종료된 중단 런 조회. `plannedPaths`는 원장 정규화 결과라 경로 겹침 판정에 재사용한다. */
  readonly listInterruptedRuns?: (limit: number, paths?: string | readonly string[]) => PreflightInterruptedRunsQuery;
  /** 경로별 `git log --since … -- <path>` 변경 수. 던지면 `unknown` 이 된다. */
  readonly countRecentChanges?: (paths: readonly string[], windowDays: number) => Readonly<Record<string, number>>;
  /** gate 관측에서 원래부터 실패하던 테스트 기록을 상태와 함께 읽는다. */
  readonly listPreexistingFailureTestFiles?: () => PreflightPreexistingFailuresStatus;
  /** 도는 런의 작업 트리에서 겹친 경로의 실제 변경을 읽는다. 이 값은 관측만 늘리고 차단을 바꾸지 않는다. */
  readonly observeWorktreePathTouches?: (run: PreflightUnfinishedRun, paths: readonly string[]) => Readonly<Record<string, WorktreePathTouchObservation>>;
  /** 시험·예외 주입용. 기본은 하니스 `self-impl/<슬러그>-<8 hex>` 규칙. */
  readonly derivePlannedBranch?: (feature: string) => string;
  /** 골 문서의 전제-목 원시 관측기. 던지면 두 규율 축은 비차단 `unknown`이 된다. */
  readonly findPremiseMockedBySignal?: (source: string) => readonly unknown[];
  /** 골 문서의 함수 반환 지점 원시 관측기. 던지면 두 규율 축은 비차단 `unknown`이 된다. */
  readonly functionExits?: (source: string, fileName?: string) => readonly { readonly exits: number }[];
  /** 안 눌릴 신호 검사기. 던지면 전제 검사 전체를 죽이지 않고 경고 한 줄로만 남긴다. */
  readonly inspectUnpressedDecisionSignals?: (ask: string) => ReturnType<typeof inspectUnpressedDecisionSignals>;
  /** ⭐ 골 문서에서 ***사람이 ask 에 «댄» 대상 경로***만 뽑는다(미주입이면 이 구분을 «안 한다`).
   *
   *  ⛔⭐ 왜 필요한가(2026-08-11 73차 · `[T]` 가 이것으로 막혔다): 충돌 판정이 쓰는 `## TRACED PATHS` 는
   *  ***「바꿀 파일」과 「근거로 읽은 파일」을 섞는다***. 실측: 한 골이 TRACED 8 인데 실제 변경은 3이었고,
   *  나머지 다섯은 *"verified …"* 같은 «근거»였다. 양쪽 런이 다 부풀려지므로 충돌 확률이 곱으로 커진다.
   *  ⇒ 📌 여기서 ***막는 동작은 바꾸지 않는다*** — 놓치는 것보다 낫다. 대신 ***「그게 대상인지 근거인지」를 말한다.***
   *    사람이 그 한 낱말로 「기다릴까 뚫을까」를 1초에 정할 수 있다. */
  readonly askTargetPaths?: (document: string) => readonly string[];
  /** 대상 경로 라벨 «안»에서 거부된 조각(이유 포함). 0건 막음 문면이 「라벨이 없다」와 「있는데 거부됐다」를 가르게 한다. */
  readonly askTargetPathRejections?: (document: string) => readonly AskTargetPathHintRejection[];
  /** AUTO-TARGET: true when the authored goal is NOT-GROUNDED with no persistent evidence (a scope card).
   *  Omitted = this distinction is not made (existing behavior). Production wires `isNotGroundedWithoutPersistentEvidence`. */
  readonly notGroundedWithoutPersistentEvidence?: (document: string) => boolean;
}

export interface AskPreflightOptions {
  readonly goalFile: string;
  readonly liveRunWindowMinutes: number;
  readonly recentChangeWindowDays: number;
  readonly openPrsLimit?: number;
  /** 중단 런 원장 조회의 최대 반환 행 수. 상한 도달은 결과의 `truncated` 상태로 남는다. */
  readonly interruptedRunsLimit?: number;
  /** ⛔ 저작 «전» 예비 검사용 — 충돌 판정에는 이 ask 힌트 경로를 쓴다.
   *  골 파일이 이미 있으면 문서의 TRACED PATHS 는 별도로 읽어 누락을 검사한다.
   *  ⚠️ 힌트는 «추정»이다. 정본은 저작된 골의 TRACED PATHS 이고 발사 직전에 다시 판정한다. */
  readonly pathsOverride?: readonly string[];
  /** 원 ask 경로와 최종 대상의 차이를 ask-outside-path 경고에 보인다. */
  readonly askOutsidePathHints?: readonly string[];
  /** 상대 선언 경로를 해석할 대상 저장소 뿌리. 라이브 흐름은 `deps.cwd()`를 넘긴다. */
  readonly declaredPathsRoot?: string;
  /** 이번에 쏠 골의 브랜치 이름. 없으면 형제 PR 축의 경고를 내지 않는다. */
  readonly plannedBranch?: string;
  /** 저작 전 ask 원문. 주면 기존 ask-marker-check로 형식을 관측하되 발사를 막지 않는다. */
  readonly askText?: string;
  /** AUTO-TARGET: target paths the harness put into the ask (candidate search), not the human.
   *  If the authored goal is NOT-GROUNDED without persistent evidence, these paths are dropped and the
   *  goal stops before launch (`no-target-paths` blocker naming the reason). */
  readonly machineSuggestedTargetPaths?: readonly string[];
}

export type PlannedBranchResolution =
  | { readonly status: 'explicit'; readonly plannedBranch: string }
  | { readonly status: 'derived'; readonly plannedBranch: string }
  | { readonly status: 'unresolved'; readonly reason: string };

export interface AskPreflightDecision {
  readonly result: LaunchPreflightResult;
  /** 발사해도 되나 — 막는 것이 없거나 사람이 강제했을 때만 true. */
  readonly shouldLaunch: boolean;
  /**
   * 형제 PR 검사에 쓸 브랜치를 «어떻게 얻었는지».
   * `unresolved` 는 「형제 0」(`sibling-pr` 경고 없음)과 ***다른 값***이다 —
   * 「못 구해 안 봤다」와 「봤는데 없다」를 접으면 다음 사람이 이 자리를 다시 판다.
   * ⛔ **선택 필드다.** 필수로 두면 tsc 게이트가 「필수 export 필드 추가」로 보고
   *   저장소 «전체» 검사로 승격해, 이 변경과 무관한 선행 오류 1,386건이 드러난다(2026-08-28 실측).
   */
  readonly plannedBranchResolution?: PlannedBranchResolution;
}

/** OP #980: fragments kept by cleanup remain inspectable traced targets, including bare names. */
function isFileShapedTracedPath(path: string): boolean {
  return path.trim().length > 0 && (!/\s/.test(path) || path.includes('/'));
}

/** Residual, empty-cover, and bare-only twins of an already-declared nested path are not injected into preflight. */
function isInjectedBareOrResidualTracedPath(
  path: string, declared: readonly string[], repositoryRoot?: string, treeEntry?: (path: string) => string | undefined,
): boolean {
  const classification = classifyTracedPathToken(path, treeEntry ? undefined : repositoryRoot);
  if (classification.kind === 'residual' || classification.kind === 'empty-cover') return true;
  if (classification.kind !== 'bare' || treeEntry?.(path) === 'blob') return false;
  return declared.some((candidate) => candidate !== path && (candidate.endsWith(`/${path}`) || candidate.endsWith(`\\${path}`)));
}

// Keep lexical `..`/`.` segments: resolving them first hides ENOTDIR behind a file parent.
function tracedFsPath(path: string, root: string): string {
  return isAbsolute(path) ? path : `${root}${root.endsWith(sep) ? '' : sep}${path}`;
}

function tracedPathExists(path: string, root: string): boolean {
  try {
    const target = tracedFsPath(path, root);
    if (!statSync(target).isFile()) return false;
    const fd = openSync(target, 'r');
    try { readSync(fd, Buffer.alloc(1), 0, 1, 0); }
    finally { closeSync(fd); }
    return true;
  }
  catch { return false; }
}

function tracedPathIsFile(path: string, root: string): boolean {
  try { return statSync(tracedFsPath(path, root)).isFile(); }
  catch { return false; }
}

function tracedPathOccupation(path: string, root: string): 'occupied' | 'missing' | 'inaccessible' {
  const target = tracedFsPath(path, root);
  try { lstatSync(target); return 'occupied'; }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return 'inaccessible';
    for (let parent = dirname(target); parent !== dirname(parent); parent = dirname(parent)) {
      try {
        if (lstatSync(parent).isSymbolicLink()) {
          try { statSync(parent); } catch { return 'inaccessible'; }
        }
      } catch (parentError) {
        if ((parentError as NodeJS.ErrnoException).code !== 'ENOENT') return 'inaccessible';
      }
    }
    return 'missing';
  }
}

/** Remove only malformed TRACED PATHS fragments before the child reads the goal file again. */
export function discardNonFileTracedPathItems(document: string, _root: string): { document: string; dropped: string[] } {
  const dropped: string[] = [];
  let inTracedPaths = false;
  const outsideStarts = new Set(linesOutsideFencedCode(document).map((line) => line.start));
  let offset = 0;
  const lines = document.split('\n').flatMap((line) => {
    const lineStart = offset;
    offset += line.length + 1;
    if (!outsideStarts.has(lineStart)) return [line];
    const body = line.replace(/\r$/, '');
    if (/^\s*##\s+TRACED PATHS\s*$/.test(body)) { inTracedPaths = true; return [line]; }
    if (inTracedPaths && /^\s*#{1,6}\s/.test(body)) inTracedPaths = false;
    if (!inTracedPaths) return [line];
    const item = /^(\s*(?:[-*+]|\d+[.)])\s+)(.*)$/.exec(body);
    if (!item) return [line];
    // OP #980: a fragment with whitespace and no slash is prose; all other forms stay verbatim.
    const fragments = item[2]!.split(' · ');
    const kept = fragments.filter((fragment) => !(/\s/.test(fragment.trim()) && !fragment.includes('/')));
    if (kept.length === fragments.length) return [line];
    if (kept.length === 0) { dropped.push(line); return []; }
    dropped.push(line);
    return [`${item[1]}${kept.join(' · ')}${line.endsWith('\r') ? '\r' : ''}`];
  });
  return { document: lines.join('\n'), dropped };
}

/** 인자 검증 — ⛔ 잘못된 값을 «조용히» 기본값으로 바꾸지 않는다(리뷰 should-fix). */
/** ⛔ 기본값은 «내부 상수»다 — 아무도 안 넘기는 인자를 계약 표면으로 두지 않는다(리뷰 must-fix). */
export const DEFAULT_LIVE_RUN_WINDOW_MINUTES = 30;
export const DEFAULT_INTERRUPTED_RUNS_LIMIT = 200;
export const DEFAULT_RECENT_CHANGE_WINDOW_DAYS = 7;
/** ⛔ 임계 상한: 7일. 분을 ms 로 바꿀 때 안전 정수를 넘지 않게 «현실적인» 상한을 둔다(리뷰 should-fix). */
export const MAX_LIVE_RUN_WINDOW_MINUTES = 7 * 24 * 60;

export function resolveLiveRunWindowMinutes(raw: unknown): number {
  if (raw === undefined || raw === null || raw === '') return DEFAULT_LIVE_RUN_WINDOW_MINUTES;
  // ⛔ CLI 는 «문자열»을 준다. `Number()` 에 통째로 맡기면 `1e2`·` 5 ` 같은 것이 조용히 통과한다
  //   ⇒ 사람이 친 문면과 도구가 쓴 값이 갈린다. 그래서 문자열은 «십진 정수 표기»만 받는다.
  if (typeof raw === 'string') {
    // ⛔ trim 하지 «않는다» — ' 5' 를 조용히 5 로 만들면 사람이 친 문면과 도구가 쓴 값이 갈린다.
    //   (리뷰가 잡았다: 내 커밋 메시지는 「거부한다」였는데 코드는 trim 해서 «받고» 있었다)
    if (!/^\d+$/.test(raw)) {
      throw new Error(`--live-run-window 는 양의 정수(분)여야 한다 — 받은 값: ${JSON.stringify(raw)}`);
    }
    const parsed = Number(raw);
    // ⛔ 아주 큰 십진 문자열은 안전 정수를 넘어 «부정확»해진다 — 그것도 거부한다.
    if (!Number.isSafeInteger(parsed) || parsed <= 0 || parsed > MAX_LIVE_RUN_WINDOW_MINUTES) {
      throw new Error(`--live-run-window 는 양의 정수(분)여야 한다 — 받은 값: ${JSON.stringify(raw)}`);
    }
    return parsed;
  }
  const value = typeof raw === 'number' ? raw : Number.NaN;
  if (!Number.isSafeInteger(value) || value <= 0 || value > MAX_LIVE_RUN_WINDOW_MINUTES) {
    throw new Error(`--live-run-window 는 양의 정수(분)여야 한다 — 받은 값: ${String(raw)}`);
  }
  return value;
}

/** ⛔ 임계 상한: 365일. 「최근」이라 부를 수 있는 범위를 넘으면 그 축은 «최근»이 아니다. */
export const MAX_RECENT_CHANGE_WINDOW_DAYS = 365;

/** ⭐ 셋째 축의 임계 해석기 — `resolveLiveRunWindowMinutes` 와 «같은 규율»을 쓴다:
 *  ⛔ 문자열은 십진 정수 표기만 받고 trim 하지 않는다(사람이 친 문면과 도구가 쓴 값이 갈리면 안 된다). */
/** 중단 런 조회 상한은 비어 있을 때만 기본값을 쓰며, 0·음수·소수는 결과를 왜곡하므로 거부한다. */
export function resolveInterruptedRunsLimit(raw: unknown): number {
  if (raw === undefined || raw === null) return DEFAULT_INTERRUPTED_RUNS_LIMIT;
  if (typeof raw !== 'number' || !Number.isSafeInteger(raw) || raw <= 0) {
    throw new Error(`interruptedRunsLimit 는 양의 안전 정수여야 한다 — 받은 값: ${String(raw)}`);
  }
  return raw;
}

export function resolveRecentChangeWindowDays(raw: unknown): number {
  if (raw === undefined || raw === null || raw === '') return DEFAULT_RECENT_CHANGE_WINDOW_DAYS;
  if (typeof raw === 'string') {
    if (!/^\d+$/.test(raw)) {
      throw new Error(`--recent-change-window 는 양의 정수(일)여야 한다 — 받은 값: ${JSON.stringify(raw)}`);
    }
    const parsed = Number(raw);
    if (!Number.isSafeInteger(parsed) || parsed <= 0 || parsed > MAX_RECENT_CHANGE_WINDOW_DAYS) {
      throw new Error(`--recent-change-window 는 양의 정수(일)여야 한다 — 받은 값: ${JSON.stringify(raw)}`);
    }
    return parsed;
  }
  const value = typeof raw === 'number' ? raw : Number.NaN;
  if (!Number.isSafeInteger(value) || value <= 0 || value > MAX_RECENT_CHANGE_WINDOW_DAYS) {
    throw new Error(`--recent-change-window 는 양의 정수(일)여야 한다 — 받은 값: ${String(raw)}`);
  }
  return value;
}


/** 첫 경로 헤더 뒤 제목을 탐색하는 물리 줄 상한 — 본문 속 `제목:` 오탐을 막는다. */
export const ASK_PROSE_TITLE_SEARCH_LINE_LIMIT = 8;

/** ask의 첫 비어 있지 않은 줄 직후 제한된 범위에서 선택적 산문 제목을 읽는다. */
export function parseAskProseTitle(askText: string): string | undefined {
  const lines = askText.split(/\r?\n/);
  const headerIndex = lines.findIndex((line) => line.trim() !== '');
  if (headerIndex < 0) return undefined;

  for (const line of lines.slice(headerIndex + 1, headerIndex + 1 + ASK_PROSE_TITLE_SEARCH_LINE_LIMIT)) {
    const match = /^\s*제목\s*[:：]\s*(.*)$/.exec(line);
    const title = match?.[1]?.trim();
    if (title) return title;
  }
  return undefined;
}


/** PTY·원장 관측의 부분 판독 불가 축을 각각 이름과 단위로 보존한다. */
function runningRunsConfidenceIndeterminateReason(running: RunningRunsResult, nowMs: number): readonly string[] {
  const reasons: string[] = [];
  const requireNonnegativeSafeInteger = (axis: string, value: number): number => {
    if (!Number.isSafeInteger(value) || value < 0) {
      throw new Error(`확신 판정 수가 유효하지 않다 (${axis}: ${String(value)})`);
    }
    return value;
  };
  const unknownRuns = requireNonnegativeSafeInteger('판정 불능 런', running.counts.unknown);
  if (unknownRuns > 0) reasons.push(`판정 불능 런 ${unknownRuns}건`);
  const notCountedPtyRefs = requireNonnegativeSafeInteger('notCountedRefCount', running.pty.notCountedRefCount);
  if (notCountedPtyRefs > 0) {
    const notCountedEntries = running.entries.filter((entry) => entry.ptyRefs.length > 0 && !running.countedStatuses.includes(entry.status));
    const ptyUpdatedAts = notCountedEntries.flatMap(({ ptyUpdatedAt }) => {
      if (ptyUpdatedAt === null) return [];
      if (!Number.isSafeInteger(ptyUpdatedAt)) throw new Error(`PTY 마지막 갱신 시각이 유효하지 않다 (${String(ptyUpdatedAt)})`);
      return [ptyUpdatedAt];
    });
    const nullPtyUpdatedAtCount = notCountedEntries.filter((entry) => entry.ptyUpdatedAt === null).length;
    const ageRange = ptyUpdatedAts.length === 0
      ? ''
      : ` · 마지막 갱신 최근 ${Math.round((nowMs - Math.max(...ptyUpdatedAts)) / 86_400_000)}일 전~오래 ${Math.round((nowMs - Math.min(...ptyUpdatedAts)) / 86_400_000)}일 전`;
    const nullCount = ptyUpdatedAts.length === 0 || nullPtyUpdatedAtCount === 0 ? '' : ` · 시각 알 수 없음 ${nullPtyUpdatedAtCount}개`;
    reasons.push(`살아 있는데 안 세어진 PTY ${notCountedPtyRefs}개${ageRange}${nullCount}`);
  }
  if (running.pty.unreadable.length > 0) reasons.push(`PTY 판독 불가 ${running.pty.unreadable.length}곳`);
  const ledgerAxes = [
    ['unreadableLedgerCount', running.ledger.unreadableLedgerCount],
    ['unreadableLedgerDirectoryCount', running.ledger.unreadableLedgerDirectoryCount],
    ['missingLedgerDirectoryCount', running.ledger.missingLedgerDirectoryCount],
    ['unreadableLedgerDirectoryAccessCount', running.ledger.unreadableLedgerDirectoryAccessCount],
    ['indeterminateLedgerDirectoryCount', running.ledger.indeterminateLedgerDirectoryCount],
  ] as const;
  const checkedLedgerAxes = ledgerAxes.map(([axis, value]) => [axis, requireNonnegativeSafeInteger(axis, value)] as const);
  const unreadableLedgerCount = checkedLedgerAxes[0][1];
  const unreadableLedgerDirectoryCount = checkedLedgerAxes[1][1];
  const missingLedgerDirectoryCount = checkedLedgerAxes[2][1];
  // 디렉터리 롤업에는 missing/access/indeterminate 구성요소가 이미 포함된다.
  const ledgerAxisTotal = unreadableLedgerCount + unreadableLedgerDirectoryCount;
  if (!Number.isSafeInteger(ledgerAxisTotal)) {
    throw new Error(`확신 판정 수가 유효하지 않다 (원장 판독 불가 또는 불확정 합계: ${ledgerAxisTotal})`);
  }
  if (unreadableLedgerCount > 0) reasons.push(`원장 판정 불능 ${unreadableLedgerCount}건`);
  if (missingLedgerDirectoryCount > 0) reasons.push(`원장을 가진 적 없는 우주 ${missingLedgerDirectoryCount}곳`);
  return reasons;
}

function oneLineConfidenceFailureDetail(error: unknown): string {
  try {
    const detail = error instanceof Error ? error.message : String(error);
    return detail.replace(/[\r\n\u0085\u2028\u2029]+/gu, ' ').trim() || '오류 내용을 읽지 못했다';
  } catch {
    return '오류 내용을 읽지 못했다';
  }
}

/** 나이 기반 기존 집계와 별도로 실제 PTY·원장을 교차한 확신 판정을 사람이 읽는 한 줄로 만든다. */
export type RunningRunsConfidenceAssessment =
  | {
    readonly assessment: 'available';
    readonly appendix: string;
    readonly confirmedCount: number;
    readonly probableCount: number;
    readonly unknownCount: number;
    readonly population: 'PTY and ledger cross-assessed runs';
    readonly crossAssessment: 'PTY·ledger';
    readonly includesTest: true;
  }
  | {
    readonly assessment: 'unavailable';
    readonly appendix: string;
    readonly failure: string;
    readonly population: 'PTY and ledger cross-assessed runs';
    readonly crossAssessment: 'PTY·ledger';
    readonly includesTest: true;
  };

const LAUNCH_PREFLIGHT_RUNNING_RUNS_BUDGET_MS = 3_000;

export function assessRunningRunsConfidence(query: (options: { includeTest: true; timeBudgetMs?: number }) => RunningRunsResult, nowMs: number = Date.now()): RunningRunsConfidenceAssessment {
  try {
    const running = query({ includeTest: true, timeBudgetMs: LAUNCH_PREFLIGHT_RUNNING_RUNS_BUDGET_MS });
    if (running.stalled) {
      throw new Error(`조회 예산 초과(${running.stalled.stage}: ${running.stalled.reason})`);
    }
    const confirmedCount = running.counts.running;
    const probableCount = running.counts['probable-running'];
    if (!Number.isSafeInteger(confirmedCount) || confirmedCount < 0 || !Number.isSafeInteger(probableCount) || probableCount < 0) {
      throw new Error('확신 판정 수가 유효하지 않다');
    }
    const indeterminateReasons = runningRunsConfidenceIndeterminateReason(running, nowMs);
    const confidence = indeterminateReasons.length === 0
      ? `확정 ${confirmedCount}건 · 추정 ${probableCount}건`
      : `판정된 것 중 확정 ${confirmedCount}건 · 추정 ${probableCount}건 · ${indeterminateReasons.join(' · ')}`;
    return {
      assessment: 'available',
      appendix: `[preflight] 실제 도는 런 확신 판정: ${confidence} (테스트 우주 포함) — 위 「그중 지금 도는 것」은 미완 런의 마지막 활동 나이 모집단, 이 줄은 PTY·원장을 교차한 판정 모집단이라 수가 달라도 정상이다`,
      confirmedCount,
      probableCount,
      unknownCount: running.counts.unknown,
      population: 'PTY and ledger cross-assessed runs',
      crossAssessment: 'PTY·ledger',
      includesTest: true,
    };
  } catch (error) {
    const failure = oneLineConfidenceFailureDetail(error);
    return {
      assessment: 'unavailable',
      appendix: `[preflight] ⚠️ 실제 도는 런 확신 판정을 얻지 못했다 (${failure}) — 위 나이 기반 집계는 그대로이며 이 경고는 발사를 막지 않는다`,
      failure,
      population: 'PTY and ledger cross-assessed runs',
      crossAssessment: 'PTY·ledger',
      includesTest: true,
    };
  }
}

/** 나이 기반 기존 집계와 별도로 실제 PTY·원장을 교차한 확신 판정을 사람이 읽는 한 줄로 만든다. */
export function renderRunningRunsConfidenceAppendix(query: (options: { includeTest: true; timeBudgetMs?: number }) => RunningRunsResult, nowMs: number = Date.now()): string {
  return assessRunningRunsConfidence(query, nowMs).appendix;
}

function resolveAskPlannedBranch(
  opts: AskPreflightOptions,
  goalDocument: string | null,
  derivePlannedBranch: ((feature: string) => string) | undefined,
): PlannedBranchResolution {
  const explicit = opts.plannedBranch?.trim() ?? '';
  if (explicit.length > 0) return { status: 'explicit', plannedBranch: explicit };
  try {
    const feature = (goalDocument ?? '').trim() || [...(opts.pathsOverride ?? [])].join('\n').trim();
    if (feature.length === 0) return { status: 'unresolved', reason: 'no-feature' };
    const plannedBranch = (derivePlannedBranch ?? plannedSelfImplBranch)(feature).trim();
    if (plannedBranch.length === 0) return { status: 'unresolved', reason: 'empty-branch' };
    return { status: 'derived', plannedBranch };
  } catch (error) {
    return {
      status: 'unresolved',
      reason: error instanceof Error ? (error.message.split('\n')[0] ?? 'threw') : String(error),
    };
  }
}

/** 골 파일 하나로 ⑵⑶ 을 모아 판정한다. `force` 는 «막힌 것을 뚫는» 뜻이다. */
export function decideAskPreflight(
  opts: AskPreflightOptions,
  deps: AskPreflightDeps,
  force: boolean,
): AskPreflightDecision {
  const limit = opts.openPrsLimit ?? 200;
  const interruptedRunsLimit = resolveInterruptedRunsLimit(opts.interruptedRunsLimit);
  // pathsOverride is an independent pre-authoring inspection, even if a stale goal file exists.
  let goalDocument: string | null = null;
  let goalRulersUnknownReason: string | undefined;
  let goalReadFailed = false;
  const resolvedGoalFile = opts.declaredPathsRoot?.trim() && !isAbsolute(opts.goalFile)
    ? resolve(opts.declaredPathsRoot, opts.goalFile)
    : opts.goalFile;
  if (!opts.pathsOverride) {
    try {
      goalDocument = deps.readGoalDocument(resolvedGoalFile);
    } catch (error) {
      goalReadFailed = true;
      goalRulersUnknownReason = `골 문서 판독 불가: ${error instanceof Error ? error.message.split('\n')[0] : String(error)}`;
    }
  } else {
    goalRulersUnknownReason = '저작 전 예비 검사에는 골 문서가 없다';
  }
  // Resolve against the caller's root, but keep injected virtual goal documents out of
  // filesystem checks when no authored file exists there.
  const hasAuthoredGoal = !opts.pathsOverride && opts.goalFile !== '' && goalDocument !== null
    && existsSync(resolvedGoalFile);
  const inspectionRoot = goalDocument === null || !hasAuthoredGoal
    ? undefined
    : opts.declaredPathsRoot?.trim() || process.cwd();
  // ⛔ 골 «판독»(읽기) 실패와 골 «해석» 실패는 고칠 곳이 다르다 — 파서가 던진 예외를 사유 코드로 바꿔
  //   원장에 «어느 검사가» 막았는지 남긴다(AUT-PREFLIGHT-REASON-OPAQUE: 두 갈래가 한 문장으로 뭉개졌다).
  let goalParseFailure: { readonly checkName: string; readonly message: string } | undefined;
  const treeEntry = rebuildTreeEntry(opts.declaredPathsRoot);
  const authoredTracedPaths = (() => {
    if (goalDocument === null) return [];
    try {
      const paths = deps.tracedPaths(goalDocument);
      return paths.filter(path => !isInjectedBareOrResidualTracedPath(path, paths, inspectionRoot, treeEntry));
    } catch (error) {
      goalParseFailure = { checkName: 'goal-parse', message: oneLineConfidenceFailureDetail(error) };
      return [];
    }
  })();
  const tracedPathsRaw = opts.pathsOverride ?? authoredTracedPaths;
  const tracedPaths = inspectionRoot && !opts.pathsOverride
    ? tracedPathsRaw.filter((path) => isFileShapedTracedPath(path)
      || (treeEntry ? treeEntry(path) === 'blob' : tracedPathExists(path, inspectionRoot)))
    : tracedPathsRaw;
  const declaredNewPaths = (() => {
    if (goalDocument === null) return new Set<string>();
    try {
      return new Set(declaredNewFilePaths(goalDocument));
    } catch (error) {
      goalParseFailure ??= { checkName: 'goal-new-paths', message: oneLineConfidenceFailureDetail(error) };
      return new Set<string>();
    }
  })();
  const invalidTracedPaths: Array<{ path: string; reason: 'occupied-new' | 'not-file' | 'missing' | 'inaccessible' }> = inspectionRoot
    ? authoredTracedPaths.flatMap<{ path: string; reason: 'occupied-new' | 'not-file' | 'missing' | 'inaccessible' }>((path) => {
      const isDeclaredNew = declaredNewPaths.has(path.replace(/^\.\//, ''));
      if (treeEntry) {
        const type = treeEntry(path);
        if (isDeclaredNew) return type ? [{ path, reason: 'occupied-new' }] : [];
        if (type === 'blob' || (!type && !isFileShapedTracedPath(path))) return [];
        return [{ path, reason: type ? 'not-file' : 'missing' }];
      }
      const occupation = tracedPathOccupation(path, inspectionRoot);
      if (!isFileShapedTracedPath(path) && occupation !== 'occupied') return [];
      if (isDeclaredNew) return occupation === 'missing' ? [] : [{ path, reason: occupation === 'occupied' ? 'occupied-new' as const : 'inaccessible' as const }];
      if (tracedPathExists(path, inspectionRoot)) return [];
      return [{ path, reason: occupation === 'occupied'
        ? (tracedPathIsFile(path, inspectionRoot) ? 'inaccessible' as const : 'not-file' as const)
        : occupation }];
    })
    : [];
  let premiseMockedBySignal: number | null = null;
  let invariantFunctionExits: number | null = null;
  if (goalDocument !== null) {
    try {
      premiseMockedBySignal = (deps.findPremiseMockedBySignal ?? findPremiseMockedBySignal)(goalDocument).length;
      invariantFunctionExits = (deps.functionExits ?? functionExits)(goalDocument, opts.goalFile).filter(({ exits }) => exits >= 2).length;
    } catch (error) {
      goalRulersUnknownReason = `골 규율 판독 불가: ${error instanceof Error ? error.message.split('\n')[0] : String(error)}`;
    }
  }
  // ⛔ 저작 전에는 pathsOverride 자체가 ask 대상 힌트다. 저작 뒤에는 골에서 뽑은 대상만 역할로 쓴다.
  const declaredAskTargetPaths = opts.pathsOverride ?? (goalDocument && deps.askTargetPaths ? deps.askTargetPaths(goalDocument) : []);
  // AUTO-TARGET: a NOT-GROUNDED goal (no persistent evidence) carries no machine-suggested target path.
  const machineSuggested = new Set((opts.machineSuggestedTargetPaths ?? []).map((path) => path.trim()).filter(Boolean));
  let notGroundedGoal = false;
  if (!opts.pathsOverride && goalDocument !== null && machineSuggested.size > 0 && deps.notGroundedWithoutPersistentEvidence) {
    try { notGroundedGoal = deps.notGroundedWithoutPersistentEvidence(goalDocument); } catch { notGroundedGoal = false; }
  }
  const notGroundedDroppedTargetPaths = notGroundedGoal ? declaredAskTargetPaths.filter((path) => machineSuggested.has(path)) : [];
  const askTargetPaths = notGroundedDroppedTargetPaths.length > 0
    ? declaredAskTargetPaths.filter((path) => !machineSuggested.has(path))
    : declaredAskTargetPaths;
  if (notGroundedDroppedTargetPaths.length > 0) {
    try {
      debug.log('harness.preflight', 'not-grounded-target-paths-dropped', { goalFile: opts.goalFile, dropped: notGroundedDroppedTargetPaths });
    } catch {
      // Observation never changes the launch decision.
    }
  }
  // 저작 뒤에는 접지가 읽은 경로와 선언 대상 경로를 함께 검사한다. 저작 전 pathsOverride는 그대로 쓴다.
  const paths = opts.pathsOverride ?? [...new Set([...tracedPaths, ...askTargetPaths])];
  const askMarkerInspection = opts.askText === undefined
    ? { askText: 'absent' as const, axes: [], warnings: [] }
    : (() => {
      const inspectionRoot = opts.declaredPathsRoot?.trim();
      const axes = inspectionRoot === undefined || inspectionRoot === ''
        ? inspectAskMarkers(opts.askText)
        : inspectAskMarkersInRoot(opts.askText, inspectionRoot);
      const consumerPathWarning = inspectionRoot === undefined || inspectionRoot === ''
        ? inspectConsumerPathWarning(opts.askText)
        : inspectConsumerPathWarningInRoot(opts.askText, inspectionRoot);
      const markerWarnings = [
        ...axes.flatMap((axis) => [
          formatAxis(axis),
          ...formatAxisObservations(axis),
        ].filter((detail) => detail.startsWith('⚠️') || detail.startsWith('❌'))),
        ...(consumerPathWarning ? [consumerPathWarning] : []),
      ];
      // 안 눌릴 신호 축은 뿌리를 쓰지 않는다 — inspectionRoot 유무와 무관하게 같이 부른다.
      const unpressedWarnings = (() => {
        try {
          const unpressed = (deps.inspectUnpressedDecisionSignals ?? inspectUnpressedDecisionSignals)(opts.askText);
          return [formatAxis(unpressed), ...formatAxisObservations(unpressed)]
            .filter((detail) => detail.startsWith('⚠️') || detail.startsWith('❌'));
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          const firstLine = message.split(/\r\n|\n|\r/, 1)[0] ?? '';
          return [`⚠️ ask 마커 — 안 눌릴 신호 검사 실패: ${firstLine}`];
        }
      })();
      const warnings = [...markerWarnings, ...unpressedWarnings];
      return { askText: 'present' as const, inspectionRoot: inspectionRoot === undefined || inspectionRoot === '' ? ASK_MARKER_REPOSITORY_ROOT : inspectionRoot, axes, warnings };
    })();
  const askMarkerWarnings = askMarkerInspection.warnings
    .map((detail) => ({ kind: 'ask-marker' as const, name: 'ask 마커', detail }));

  let openPrs: readonly PreflightOpenPr[] | null = null;
  let openPrsUnknownReason: string | undefined;
  try {
    openPrs = deps.listOpenPrs(limit);
  } catch (error) {
    openPrsUnknownReason = `열린 PR 조회 실패: ${error instanceof Error ? error.message.split('\n')[0] : String(error)}`;
  }

  let unfinishedRuns: readonly PreflightUnfinishedRun[] | null = null;
  let unfinishedRunsUnknownReason: string | undefined;
  try {
    unfinishedRuns = deps.listUnfinishedRuns(askTargetPaths.length === 1 ? askTargetPaths[0] : undefined).map((run) => {
      const hit = Array.isArray(run.plannedPaths) ? run.plannedPaths.filter((path) => paths.includes(path)) : [];
      if (hit.length === 0) return run;
      try {
        return { ...run, worktreePathTouches: (deps.observeWorktreePathTouches ?? observeWorktreePathTouches)(run, hit) };
      } catch {
        return {
          ...run,
          worktreePathTouches: Object.fromEntries(hit.map((path) => [path, {
            state: 'unreadable' as const, uncommitted: 'unreadable' as const, committed: 'unreadable' as const,
          }])),
        };
      }
    });
  } catch (error) {
    unfinishedRunsUnknownReason = `미완 런 조회 실패: ${error instanceof Error ? error.message.split('\n')[0] : String(error)}`;
  }

  let completedRuns: PreflightCompletedRunsQuery | null | undefined;
  let completedRunsUnknownReason: string | undefined;
  if (deps.listCompletedRuns) {
    try {
      completedRuns = deps.listCompletedRuns(interruptedRunsLimit, askTargetPaths.length === 0 ? undefined : askTargetPaths);
    } catch (error) {
      completedRuns = null;
      completedRunsUnknownReason = `완료 런 조회 실패: ${error instanceof Error ? error.message.split('\n')[0] : String(error)}`;
    }
  }

  let interruptedRuns: PreflightInterruptedRunsQuery | null | undefined;
  let interruptedRunsUnknownReason: string | undefined;
  if (deps.listInterruptedRuns) {
    try {
      interruptedRuns = deps.listInterruptedRuns(interruptedRunsLimit, askTargetPaths.length === 0 ? undefined : askTargetPaths);
    } catch (error) {
      interruptedRuns = null;
      interruptedRunsUnknownReason = `중단 런 조회 실패: ${error instanceof Error ? error.message.split('\n')[0] : String(error)}`;
    }
  }

  // ⛔⭐ 셋째 축 «배선» — 이것이 없으면 `countRecentChanges` 는 «호출되지 않는 API 표면»이고
  //   새 축은 런타임에서 영영 `unknown` 이다(2026-08-11 엘라누스 리뷰 must-fix ②).
  //   ⭐ 조회기가 «아예 없을» 때도 「변경 없음」이 아니라 ***「배선되지 않았다」***고 말한다 —
  //     이 저장소의 「0」과 「못 셈」 규율이 여기서도 같다.
  let recentChanges: Readonly<Record<string, number>> | null = null;
  let recentChangesUnknownReason: string | undefined;
  if (!deps.countRecentChanges) {
    recentChangesUnknownReason = '최근 변경 조회기가 배선되지 않았다';
  } else if (paths.length === 0) {
    // ⛔ 대상 경로가 없으면 「최근 변경 0건」이 아니라 «잴 것이 없었다»다.
    recentChangesUnknownReason = '대상 경로가 없어 최근 변경을 재지 못했다';
  } else {
    try {
      recentChanges = deps.countRecentChanges(paths, opts.recentChangeWindowDays);
    } catch (error) {
      recentChangesUnknownReason = `최근 변경 조회 실패: ${error instanceof Error ? error.message.split('\n')[0] : String(error)}`;
    }
  }

  let preexistingFailures: PreflightPreexistingFailuresStatus;
  try {
    preexistingFailures = (deps.listPreexistingFailureTestFiles ?? listPreexistingFailureTestFiles)();
  } catch (error) {
    preexistingFailures = { state: 'unreadable', reason: `gate preexisting 실패 기록 조회 실패: ${error instanceof Error ? error.message.split('\n')[0] : String(error)}` };
  }

  const runningRunsConfidence = assessRunningRunsConfidence(deps.queryRunningRuns ?? ((options) => queryRunningRuns({ ...options, caller: 'launch-preflight' })), Date.now());
  try {
    debug.log('harness.preflight', 'running-runs-confidence', runningRunsConfidence);
  } catch {
    // Preflight observations never change the launch decision.
  }
  const plannedBranchResolution = resolveAskPlannedBranch(opts, goalDocument, deps.derivePlannedBranch);

  const result = evaluateLaunchPreflight({
    paths,
    ...(opts.declaredPathsRoot === undefined ? {} : { declaredPathsRoot: opts.declaredPathsRoot }),
    openPrs,
    openPrsLimit: limit,
    unfinishedRuns,
    ...(completedRuns === undefined ? {} : { completedRuns }),
    ...(interruptedRuns === undefined ? {} : { interruptedRuns }),
    liveRunWindowMs: opts.liveRunWindowMinutes * 60_000,
    recentChanges,
    premiseMockedBySignal,
    invariantFunctionExits,
    ...(goalRulersUnknownReason ? { goalRulersUnknownReason } : {}),
    preexistingFailures,
    ...(askTargetPaths.length > 0 ? { askTargetPaths } : {}),
    ...(notGroundedDroppedTargetPaths.length > 0 ? { notGroundedDroppedTargetPaths } : {}),
    ...(askTargetPaths.length === 0 && goalDocument && deps.askTargetPathRejections
      ? { askTargetPathRejections: deps.askTargetPathRejections(goalDocument) }
      : {}),
    ...(opts.askOutsidePathHints === undefined ? {} : { askOutsidePathHints: opts.askOutsidePathHints }),
    askMarkerObservation: askMarkerInspection,
    // ⛔ `opts.plannedBranch` 가 «아니라» 해석 결과를 쓴다 — 명시가 없으면 스스로 구한 것이 들어가야
    //   형제 경고가 실제로 뜬다. 옛 줄은 명시 값만 통과시켜 이 축이 «영영 안 떴다»(2026-08-28 실측).
    ...(plannedBranchResolution.status === 'unresolved' ? {} : { plannedBranch: plannedBranchResolution.plannedBranch }),
    recentChangeWindowDays: opts.recentChangeWindowDays,
    ...(openPrsUnknownReason ? { openPrsUnknownReason } : {}),
    ...(unfinishedRunsUnknownReason ? { unfinishedRunsUnknownReason } : {}),
    ...(completedRunsUnknownReason ? { completedRunsUnknownReason } : {}),
    ...(interruptedRunsUnknownReason ? { interruptedRunsUnknownReason } : {}),
    ...(recentChangesUnknownReason ? { recentChangesUnknownReason } : {}),
  });
  // Research goals produce evidence documents and may have no implementation paths.
  // Scope the exemption to an authored research goal; pre-authoring and other goal
  // kinds still require a readable or explicitly new traced path.
  const researchGoalMayOmitTracedPaths = hasAuthoredGoal
    && goalDocument !== null
    && parseGoalType(goalDocument) === 'research';
  const missingTracedPathBlockers: LaunchPreflightBlocker[] = [
    ...(treeEntry ? (opts.pathsOverride ?? []).filter(path => treeEntry(path) !== 'blob').map(path => ({
      kind: 'missing-traced-path' as const,
      name: `실재하지 않는 rebuild 대상 경로: ${path}`,
      detail: `발사 기준 ${prRebuildLaunchCommit(opts.declaredPathsRoot!)} 트리에서 대상 파일을 확인할 수 없다`,
      reasonCode: 'missing-traced-path' as const,
      checkName: 'missing',
      targetPath: path,
    })) : []),
    // ⛔ 해석 실패를 「traced path 0」으로 한 번 더 뭉개지 않는다 — 그건 다른 갈래다.
    ...(hasAuthoredGoal && authoredTracedPaths.length === 0 && goalParseFailure === undefined && !researchGoalMayOmitTracedPaths ? [{
      kind: 'missing-traced-path' as const,
      name: '최종 골의 TRACED PATHS 경로 0',
      detail: '정리 후 보존된 traced 경로가 없다 — 실제 파일 또는 유효한 신설: 파일 경로를 골에 선언해야 발사할 수 있다',
      reasonCode: 'missing-traced-path' as const,
      checkName: 'empty-traced-paths',
    }] : []),
    ...invalidTracedPaths.map(({ path, reason }) => ({
      kind: 'missing-traced-path' as const,
      name: reason === 'occupied-new' ? `신설 traced path 가 이미 점유됨: ${path}`
        : reason === 'not-file' ? `traced path 가 파일이 아님: ${path}`
          : reason === 'inaccessible' ? `traced path 경로 접근 불가: ${path}` : `실재하지 않는 traced path: ${path}`,
      detail: reason === 'occupied-new'
        ? `골의 신설: 경로 ${path} 가 이미 파일·디렉터리·링크로 점유돼 있다 — 새 파일 경로를 바로잡아야 한다`
        : reason === 'not-file'
          ? `골의 TRACED PATHS 경로 ${path} 가 존재하지만 읽을 수 있는 파일이 아니다 — 파일 경로를 바로잡아야 한다`
          : reason === 'inaccessible'
            ? `골의 TRACED PATHS 경로 ${path} 를 검사할 수 없다 — 부모가 파일이거나 접근 권한이 없다. 경로를 바로잡아야 한다`
            : `골의 TRACED PATHS 에 선언됐지만 ${inspectionRoot} 에 없고 유효한 신설: 목록에도 없다 — 발사 전에 골 경로를 바로잡아야 한다. 신설은 파일 경로로(확장자 포함) 선언한다`,
      reasonCode: 'missing-traced-path' as const,
      checkName: reason,
      targetPath: path,
    })),
  ];
  const goalReadBlockers: LaunchPreflightBlocker[] = goalReadFailed ? [{
    kind: 'goal-unreadable',
    name: `골 문서 판독 불가: ${opts.goalFile}`,
    detail: `${goalRulersUnknownReason} — 최종 골의 traced path 를 확인할 수 없어 발사를 멈춘다`,
    reasonCode: 'goal-unreadable' as const,
    checkName: 'goal-read',
    targetPath: resolvedGoalFile,
  }] : [];
  const goalParseBlockers: LaunchPreflightBlocker[] = goalParseFailure ? [{
    kind: 'goal-unreadable',
    name: `골 문서 해석 실패: ${opts.goalFile}`,
    detail: `${goalParseFailure.checkName} 검사가 골 문서를 해석하지 못했다(${goalParseFailure.message}) — 골 판독 실패(goal-unreadable)도 traced path 오류(missing-traced-path)도 아닌 별개 갈래다 · 어느 검사가 막았는지는 checkName 이 가른다 — 골의 TRACED PATHS · 신설: 문면을 바로잡아야 한다`,
    reasonCode: 'goal-parse' as const,
    checkName: goalParseFailure.checkName,
    targetPath: resolvedGoalFile,
  }] : [];
  const decisionResult = {
    ...result,
    // ⛔ 해석 실패를 「대상 경로 0」 문면으로 덮지 않는다 — 사유 코드가 이미 그 자리를 말한다.
    blockers: [
      ...result.blockers.filter((blocker) => (goalParseFailure === undefined && !researchGoalMayOmitTracedPaths) || blocker.kind !== 'no-target-paths'),
      ...missingTracedPathBlockers, ...goalParseBlockers, ...goalReadBlockers,
    ],
    warnings: [...result.warnings, ...askMarkerWarnings],
    runningRunsConfidenceAppendix: runningRunsConfidence.appendix,
  };
  emittedAskMarkerObservations.add(decisionResult);
  return {
    result: decisionResult,
    shouldLaunch: missingTracedPathBlockers.length === 0 && goalParseBlockers.length === 0 && goalReadBlockers.length === 0
      && (decisionResult.blockers.length === 0 || force),
    plannedBranchResolution,
  };
}

/** 원장 엔트리 → 전제 검사 입력. ⛔ `as never` 로 형태를 «숨기지» 않는다(리뷰 must-fix).
 *  실제 엔트리는 `plannedPaths` 가 배열이거나 사유 문자열이고, 나이가 없을 수도 있다. */
export function toPreflightUnfinishedRun(entry: unknown): PreflightUnfinishedRun | null {
  if (typeof entry !== 'object' || entry === null) return null;
  const record = entry as Record<string, unknown>;
  const runId = typeof record.runId === 'string' ? record.runId : null;
  if (!runId) return null;
  const rawPaths = record.plannedPaths;
  // ⛔ 배열인데 문자열이 아닌 원소가 섞이면 «조용히 걸러» 빈 배열로 만들지 않는다 —
  //   그러면 malformed 가 unreadableRuns 에도 안 잡힌다(리뷰 should-fix).
  const plannedPaths: readonly string[] | string = Array.isArray(rawPaths)
    ? (rawPaths.every((value) => typeof value === 'string') ? (rawPaths as string[]) : 'planned-paths-malformed')
    : typeof rawPaths === 'string' ? rawPaths : 'planned-paths-unavailable';
  const rawAge = record.lastActivityAgeMs;
  const lastActivityAgeMs = typeof rawAge === 'number' ? rawAge : null;
  const lifecycle = typeof record.lifecycle === 'string' ? record.lifecycle as UnfinishedRunLifecycle : undefined;
  const ledgerDirectory = typeof record.ledgerDirectory === 'string' ? record.ledgerDirectory : undefined;
  const explicitWorktreePath = typeof record.worktreePath === 'string' ? record.worktreePath : undefined;
  const goalId = typeof record.goalId === 'string' ? record.goalId : undefined;
  const ledgerWorktreePaths = explicitWorktreePath || !ledgerDirectory ? [] : (() => {
    try {
      return loadRunLedger(runId, ledgerDirectory)
        ?.flatMap((event) => event.event === 'worktree' && typeof event.data.path === 'string' ? [event.data.path] : []) ?? [];
    } catch {
      return [];
    }
  })();
  const persistedRun = explicitWorktreePath || !ledgerDirectory ? null : loadSelfDevRun(runId, selfDevRunsDir(resolve(ledgerDirectory, '..')));
  const persistedWorktreePaths = persistedRun?.results
    .flatMap((result) => typeof result.worktreePath === 'string' ? [result.worktreePath] : []) ?? [];
  const matchingWorktreePaths = goalId === undefined
    ? persistedWorktreePaths
    : persistedRun?.results.flatMap((result) => result.feature === goalId && typeof result.worktreePath === 'string' ? [result.worktreePath] : []) ?? [];
  const uniqueLedgerWorktreePaths = [...new Set(ledgerWorktreePaths)];
  const uniqueWorktreePaths = [...new Set(matchingWorktreePaths)];
  const worktreePath = explicitWorktreePath
    ?? (uniqueLedgerWorktreePaths.length === 1 ? uniqueLedgerWorktreePaths[0] : undefined)
    ?? (uniqueWorktreePaths.length === 1 ? uniqueWorktreePaths[0] : undefined);
  return {
    runId,
    plannedPaths,
    lastActivityAgeMs,
    ...(lifecycle === undefined ? {} : { lifecycle }),
    ...(ledgerDirectory === undefined ? {} : { ledgerDirectory }),
    ...(worktreePath === undefined ? {} : { worktreePath }),
  };
}

/** 선택된 저작 입력의 종속 인자 검증 — 입력 배타성은 selectDevAuthorInput만 소유한다.
 *  던지면 CLI 가 그대로 실패한다. 반환값은 검증된 임계(분)다. */
export function prepareAskLaunch(
  authorInput: DevAuthorInput | undefined,
  opts: {
    readonly forcePreflight?: unknown;
    readonly liveRunWindow?: unknown;
    readonly recentChangeWindow?: unknown;
  },
): { readonly liveRunWindowMinutes: number; readonly recentChangeWindowDays: number } {
  // ⛔ 종속 인자를 «조용히» 무시하지 않는다 — 사람이 준 것이 아무 일도 안 하면 그것은 거짓 산출이다.
  if (!authorInput && (opts.forcePreflight === true || opts.liveRunWindow !== undefined || opts.recentChangeWindow !== undefined)) {
    throw new Error('--force-preflight · --live-run-window · --recent-change-window 는 --ask 또는 --say 와 함께만 쓴다');
  }
  // ⛔ 저작(100초 넘음)보다 «먼저» 검증한다 — 뒤에 두면 잘못된 인자를 100초 뒤에야 안다.
  return {
    liveRunWindowMinutes: resolveLiveRunWindowMinutes(opts.liveRunWindow),
    recentChangeWindowDays: resolveRecentChangeWindowDays(opts.recentChangeWindow),
  };
}

/** ⛔⭐⭐⭐ 막혔을 때 «묻는다» — 대표 2026-08-11: *"draft·PR 이 열려 있어서 의중을 물어본다거나 할 때…
 *  물음 과정이 있어야 할 것 같은데요"*.
 *
 *  🔎 그때까지: 막히면 `exit 1` 로 끝났고, 「기다릴까 뚫을까」는 ***사람이 100% 스스로*** 판단했다.
 *    그리고 사람이 고른 것을 «아무도 세지 않아서» 임계를 수로 정할 근거도 안 쌓였다.
 *  ⛔ 그래서 이 판은 ***「묻기」만*** 넣는다 — 자동 판정도, 임의 임계도 만들지 않는다.
 *    (임계는 「사람이 실제로 무엇을 골랐나」가 쌓인 «뒤에» 수로 정한다.)
 *  ⛔ 무인 계약은 그대로다 — 대화형이 아니면 종전처럼 막고 끝낸다. */
export type BlockedPromptMode = 'not-blocked' | 'abort-noninteractive' | 'ask';

export function planBlockedPrompt(result: LaunchPreflightResult, interactive: boolean): BlockedPromptMode {
  if (result.blockers.length === 0) return 'not-blocked';
  return interactive ? 'ask' : 'abort-noninteractive';
}

/** 사람이 친 한 줄 → 셋 중 하나. ⛔ 「모르겠다」(빈 줄)는 ***그만두기***다 —
 *  되돌리기 어려운 쪽(발사)을 기본값으로 두지 않는다. */
export type BlockedChoice = 'abort' | 'force' | 'inspect';

export function parseBlockedChoice(reply: string): BlockedChoice {
  const trimmed = reply.trim().toLowerCase();
  if (trimmed === 'f' || trimmed === 'force' || trimmed === '뚫') return 'force';
  if (trimmed === 'i' || trimmed === 'inspect' || trimmed === '보기') return 'inspect';
  return 'abort';
}

/** ⛔ 「무엇을 보면 되나」를 «막은 것마다» 한 줄로 준다 — 사람이 그 자리에서 조회할 수 있게.
 *  ⭐ 여기서 «대신 조회하지» 않는다: 이 층은 순수하고, 조회는 사람이 자기 창에서 한다.
 *    (그리고 그 명령이 산출에 남으면 다음 사람도 같은 길을 쓴다.) */
export function renderBlockedInspection(result: LaunchPreflightResult): string {
  const lines: string[] = ['[preflight] 🔎 막은 것을 이렇게 봅니다:'];
  for (const blocker of result.blockers) {
    if (blocker.kind === 'open-pr') {
      lines.push(`[preflight]   ${blocker.name} → bun bin/elanous.mjs gh pr view ${blocker.name.replace('#', '')} --json title,isDraft,updatedAt,files`);
    } else if (blocker.kind === 'live-run') {
      lines.push(`[preflight]   ${blocker.name} → bun bin/elanous.mjs self run-ledger ${blocker.name} | tail -5`);
    } else {
      lines.push(`[preflight]   ${blocker.name} — ${blocker.detail}`);
    }
  }
  return lines.join('\n');
}

/** ⛔⭐⭐⭐ 「이것이 N번째입니다」 — 🅣 전수(2026-08-11)가 내 물음을 정정한 자리.
 *
 *  📏 실측: 막힘 37건 중 사람이 「기다릴까·뚫을까」를 «막힌 뒤에» 고른 표본은 «0건»이었다.
 *    force 12건은 전부 «처음부터 붙여서 온» 사전 결정이었다.
 *  ⭐ 대신 관측된 행동은 «같은 것을 다시 쳤다» — 같은 경로 집합이 7회 연속 같은 이유로
 *    막혔고(65분) force 는 «한 번도» 안 썼다.
 *  🎯 ⇒ 막는 자리에서 물을 것은 「어떻게 지나갈까」가 아니라 「이것이 N번째라는 걸 아십니까」다.
 *  ⛔ 그리고 이것이 71차 인계 §3 의 「더미의 절반이 같은 골의 반복 저작」에 «기전»을 준다 —
 *    79분에 여섯이 저작된 그 장면과 같은 형태다. 사람은 막힌 줄 모르고 다시 친다.
 */
export interface PriorBlockSample {
  readonly paths: readonly string[];
  readonly blockerKinds: readonly string[];
}

/** ⛔ 「같은 것」의 뜻을 정한다 — 대상 경로 «집합»이 같고 막힌 이유가 겹칠 때.
 *  ⚠️ 골 파일 기준으로 세면 안 된다: `dev --say` 는 매번 «새 골 문서»를 만들어 그 자가 «항상 0» 을 낸다
 *    (🅣 가 그 자를 먼저 의심해서 걸렀다 — 퇴화 검사 ⓑ「항상 영」의 실사례).
 *  ⛔ 셀 수 없으면 0 이 아니라 «못 셌다»여야 하므로, 호출자가 표본을 못 얻으면 이 함수를 «부르지 않는다». */
export function countRepeatedBlocks(
  prior: readonly PriorBlockSample[],
  paths: readonly string[],
  blockerKinds: readonly string[],
): number {
  if (paths.length === 0 || blockerKinds.length === 0) return 0;
  const key = [...paths].sort().join(' ');
  const kinds = new Set(blockerKinds);
  return prior.filter((sample) => {
    if ([...sample.paths].sort().join(' ') !== key) return false;
    return sample.blockerKinds.some((kind) => kinds.has(kind));
  }).length;
}

/** 사람에게 보일 한 줄. ⛔ 0 이면 «아무 말도 하지 않는다» — 「0번째입니다」는 소음이다. */
export function renderRepeatedBlockNotice(count: number): string | null {
  if (count <= 0) return null;
  return `[preflight] 🔁 이 경로 집합은 최근에 «같은 이유로 ${count}번» 막혔습니다`
    + ' — 또 치기 전에 「무엇이 달라졌나」를 보십시오';
}

// ── A2 · 저작의 «맹점 창» ───────────────────────────────────────────────
// 🔎 기전(🅣 가 71차에 발견 · 72차에 재확인): `dev --ask/--say` 는 저작에 100~110초를 쓰는데
//   그 동안 그 런은 ***아무 원장에도 없다***. 그래서 두 창이 동시에 저작하면 서로를 못 본다 —
//   71차에 실제로 두 트랙이 같은 파일(run-ledger.ts)을 칠 뻔했고 «채널 발신»으로만 막았다.
// ⛔ 후보 ⓐ(저작 시작을 원장에 남긴다)는 ***「예정 경로 모름」 항목을 늘려*** 미완 판별을 흐린다.
//   ⇒ 새 상태를 만들지 않고, ***이미 남는 관측***(`ask-pre-preflight`)을 읽는다. 쓰기가 «없다».
// ⛔ 그리고 이것은 ***막는 검사가 아니라 「이름을 대는」 경고***다 — 상대 창이 내 앞선 발사일 수도 있고,
//   그 판단은 사람이 3초에 한다(72차 B1 에서 「수가 아니라 이름으로」가 옳았던 그 결).

/** 저작을 «시작한» 다른 관측 하나. `atMs` 는 그 관측이 남은 시각(epoch ms). */
export interface RecentAuthoringSample {
  readonly atMs: number;
  readonly paths: readonly string[];
}

export interface ConcurrentAuthoringOverlap {
  readonly atMs: number;
  readonly agoMinutes: number;
  readonly sharedPaths: readonly string[];
}

/** ⛔ 창은 «저작 시간»에서 나온다 — 임의 임계가 아니다.
 *  📏 저작 실측이 100~110초이므로, 그 앞뒤를 덮는 5분을 맹점 창으로 본다.
 *  ⚠️ 넓히면 「내 앞선 발사」가 매번 걸려 B1 의 그 병(거의 항상 참 ⇒ 안 읽는다)이 된다. */
export const ASK_AUTHORING_BLIND_WINDOW_MS = 5 * 60_000;

/** 지금 저작하려는 경로와 «겹치는» 최근 저작을 고른다(최신 순).
 *  ⛔ 빈 배열은 「겹침 없음」이고, 호출자가 표본을 «못 얻으면» 이 함수를 부르지 않는다
 *  (0 과 「못 셌음」을 같은 값으로 만들지 않는다 — 이 파일의 기존 규율). */
export function classifyConcurrentAuthoring(
  paths: readonly string[],
  samples: readonly RecentAuthoringSample[],
  nowMs: number,
  windowMs: number = ASK_AUTHORING_BLIND_WINDOW_MS,
): ConcurrentAuthoringOverlap[] {
  const mine = new Set(paths);
  if (mine.size === 0) return [];
  return samples
    .filter((sample) => sample.atMs <= nowMs && nowMs - sample.atMs <= windowMs)
    .flatMap((sample) => {
      const shared = [...new Set(sample.paths)].filter((path) => mine.has(path));
      return shared.length
        ? [{ atMs: sample.atMs, agoMinutes: Math.round((nowMs - sample.atMs) / 60_000), sharedPaths: shared }]
        : [];
    })
    .sort((left, right) => right.atMs - left.atMs);
}

/** ⛔ 「수」가 아니라 «이름»을 준다 — 사람이 그것만으로 「내 앞선 발사인가」를 가른다. */
export function renderConcurrentAuthoringNotice(overlaps: readonly ConcurrentAuthoringOverlap[]): string | null {
  if (overlaps.length === 0) return null;
  const lines = overlaps.slice(0, 3).map(({ agoMinutes, sharedPaths }) =>
    `[preflight]      · ${agoMinutes}분 전 · ${sharedPaths.join(' ')}`);
  return [
    `[preflight] ⚠️ 최근 ${Math.round(ASK_AUTHORING_BLIND_WINDOW_MS / 60_000)}분 안에 «같은 경로»로 저작을 시작한 것이 ${overlaps.length}건 있다`
      + ' — 다른 창일 수도, 내 앞선 발사일 수도 있다(도구는 그것을 못 가른다)',
    ...lines,
  ].join('\n');
}
