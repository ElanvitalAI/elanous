/**
 * STOP-RECORD (0.2.20 P0) — 런이 «멈춘» 자리마다 런 원장에 `event='stop'` 한 줄을 «더한다».
 *
 * 멈추는 자리 넷이 이 함수 하나를 부른다:
 *   ① 병합 보류(`mergeReason !== 'auto'`) · ② implement aborted — `orchestrator.ts` `runSelfImplement`
 *   ③ Pod exit 비0 — `harness-cli-command.ts` `onPod`
 *   ④ 발사 직후 자식 비0 종료(launch-failed) — `tasks-cli.ts` `defaultTaskLauncher`
 *
 * ⛔ 보존 계약: 기존 PR 본문·런 원장 항목·logs.db 사건(exit-classified 등)은 손대지 않고 «더하기»만 한다.
 * ⭐ 이 스키마(`RunStopRecord`·`RUN_STOP_CLASSES`)는 STOP-AUTOHEAL 이 읽는다 — 칸 이름·닫힌 목록을 바꾸지 않는다(더하기만).
 */
import { RUN_NO_PROGRESS_CLASS } from '../kit/failure-class/run.js';
import { debug } from '../debug/log.js';
import { detectScopeStopContradiction } from './goal-author.js';
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { appendRunLedgerEntryChecked, runLedgerDir, runLedgerPath, type RunLedgerEntry, type RunLedgerWriter, type RunShardIdentity } from './run-ledger.js';
import type { PodChildEvidence } from '../task-orchestrator/surfaces/self-implement.js';
import { defaultOverlaysDir, loadGraphOverlays } from './graph-overlay-yaml.js';

/** 닫힌 목록 — 못 고르면 `unclassified`. */
export const RUN_STOP_CLASSES = [
  'env-unrelated', 'main-sync', 'pod-died', 'pod-vanished', 'review-repeat',
  'review-out-of-scope', 'review-budget-exhausted', 'scope-escape', 'scope-blocked', 'evidence-uncovered', 'fabric', 'launch-failed', 'gate-failed',
  'implement-aborted', 'out-of-scope-held', 'provider-auth-missing', 'provider-unavailable',
  'merge-held-release-path', 'pr-guard-failed', 'gate-unmeasured', 'no-review-provider', RUN_NO_PROGRESS_CLASS, 'unclassified',
] as const;
export type RunStopClass = typeof RUN_STOP_CLASSES[number];

/** 런 원장 `event='stop'` 줄의 `data` 모양(STOP-AUTOHEAL 이 소비한다). */
export interface RunStopRecord {
  class: RunStopClass;
  /** Last known stop site; absent in older ledger rows. */
  site?: string;
  /** 한 줄 · ≤120자 · 결정 라벨(원 로그 꼬리 금지). */
  cause: string;
  /** 근거 위치 — PR URL · `run-ledger:<runId>:<event>` · 파일 경로. */
  evidenceRef: string;
  /** 다음 한 수(사람·힐러가 읽는다). */
  nextMove: string;
  /** Facts from the complete child JSON, lifted before the Pod stdout tail is shortened. */
  childEvidence?: PodChildEvidence;
  /** Exact structured Pod error code, when the host received one. */
  terminationReason?: 'pod-job-failed';
  /** Safe terminal-attempt facts and a digest-addressed artifact; raw provider/child text is excluded. */
  terminalEvidence?: RunStopTerminalEvidence;
}

export type RunStopReasonCode = 'tdd-evidence-missing' | 'goal-only-same-cell' | 'decomposition-401-invalid-api-key' | 'provider-credential-failure' | 'unknown';
export type RunStopFact = string | number | boolean | 'unknown';
export interface RunStopChildAttempt {
  childRunId: RunStopFact;
  job: RunStopFact;
  attempt: RunStopFact;
  stage: RunStopFact;
  outcome: RunStopFact;
  exitCode: RunStopFact;
  reasonCode: RunStopReasonCode;
}
export interface RunStopTerminalEvidence {
  childRunId: RunStopFact;
  job: RunStopFact;
  attempt: RunStopFact;
  stage: RunStopFact;
  node: RunStopFact;
  outcome: RunStopFact;
  exitCode: RunStopFact;
  reasonCode: RunStopReasonCode;
  childAttempts: RunStopChildAttempt[];
  detailArtifact: { path: RunStopFact; byteLength: RunStopFact; sha256: RunStopFact };
}

export const RUN_STOP_EVENT = 'stop';
export const RUN_STOP_CAUSE_MAX = 120;

type RunStopListener = (entry: RunLedgerEntry) => void;
const runStopListeners = new Set<RunStopListener>();

/** Subscribe to live terminal run-stop facts. The durable ledger remains the source of truth. */
export function onRunStop(listener: RunStopListener): () => void {
  runStopListeners.add(listener);
  return () => { runStopListeners.delete(listener); };
}

export interface RunStopInput {
  runId: string;
  goalId?: string;
  shardIdentity?: RunShardIdentity;
  /** 닫힌 목록 밖이거나 비면 `unclassified`. */
  class?: string;
  cause: string;
  evidenceRef: string;
  nextMove: string;
  /** 관측용 — 어느 자리가 불렀나(merge-hold · implement-aborted · draft-pr-open-failed · pod-exit · launch-failed). */
  site?: string;
  childEvidence?: PodChildEvidence;
  terminationReason?: 'pod-job-failed';
  terminalEvidence?: Omit<RunStopTerminalEvidence, 'detailArtifact'>;
  /** Test seam; production persists only the sanitized structured artifact. */
  writeEvidenceArtifact?: (path: string, bytes: Buffer) => void;
}

const UNKNOWN: RunStopFact = 'unknown';
const SAFE_TOKEN = /^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,159}$/u;
const RUN_STOP_REASON_CODES: readonly RunStopReasonCode[] = ['tdd-evidence-missing', 'goal-only-same-cell', 'decomposition-401-invalid-api-key', 'provider-credential-failure', 'unknown'];

function safeRunStopFact(value: unknown): RunStopFact {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return Number.isSafeInteger(value) ? value : UNKNOWN;
  if (typeof value !== 'string' || !value.trim() || !SAFE_TOKEN.test(value.trim())) return UNKNOWN;
  return value.trim();
}

function safeRunStopReasonCode(value: unknown): RunStopReasonCode {
  return typeof value === 'string' && (RUN_STOP_REASON_CODES as readonly string[]).includes(value) ? value as RunStopReasonCode : 'unknown';
}

function writeTerminalEvidenceArtifact(input: RunStopInput, record: Omit<RunStopRecord, 'terminalEvidence'>): RunStopTerminalEvidence | undefined {
  if (!input.terminalEvidence) return undefined;
  const facts = input.terminalEvidence;
  const safeEvidence = {
    childRunId: safeRunStopFact(facts.childRunId), job: safeRunStopFact(facts.job), attempt: safeRunStopFact(facts.attempt),
    stage: safeRunStopFact(facts.stage), node: safeRunStopFact(facts.node), outcome: safeRunStopFact(facts.outcome),
    exitCode: safeRunStopFact(facts.exitCode), reasonCode: safeRunStopReasonCode(facts.reasonCode),
    childAttempts: facts.childAttempts.slice(-8).map((item) => ({
      childRunId: safeRunStopFact(item.childRunId), job: safeRunStopFact(item.job), attempt: safeRunStopFact(item.attempt),
      stage: safeRunStopFact(item.stage), outcome: safeRunStopFact(item.outcome), exitCode: safeRunStopFact(item.exitCode),
      reasonCode: safeRunStopReasonCode(item.reasonCode),
    })),
  };
  const bytes = Buffer.from(`${JSON.stringify({ runId: input.runId, site: safeRunStopFact(input.site), class: record.class, terminalEvidence: safeEvidence }, null, 2)}\n`, 'utf8');
  try {
    // Validate the run id through the canonical ledger contract before using it in a path.
    runLedgerPath(input.runId);
    const path = join(runLedgerDir(), 'stop-cause-evidence', `${input.runId}.json`);
    if (input.writeEvidenceArtifact) input.writeEvidenceArtifact(path, bytes);
    else {
      mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
      writeFileSync(path, bytes, { mode: 0o600 });
    }
    return { ...safeEvidence, detailArtifact: { path, byteLength: bytes.byteLength, sha256: createHash('sha256').update(bytes).digest('hex') } };
  } catch {
    return { ...safeEvidence, detailArtifact: { path: UNKNOWN, byteLength: UNKNOWN, sha256: UNKNOWN } };
  }
}

/** Classify only named failure markers. Free-form strings are inspected, never copied to durable evidence. */
export function classifyRunStopReason(input: { detail?: unknown; terminationReason?: unknown; providerErrorCategory?: unknown; observedText?: readonly unknown[] }): RunStopReasonCode {
  const text = [input.detail, ...(input.observedText ?? [])].filter((value): value is string => typeof value === 'string').join('\n').toLowerCase();
  if (input.terminationReason === 'goal-only-rework-exhausted') return 'goal-only-same-cell';
  if (/goal-only-rework-exhausted/u.test(text)) return 'goal-only-same-cell';
  if (/tdd-evidence-missing/u.test(text)) return 'tdd-evidence-missing';
  // Require a decomposition context as well as both credential markers; generic 401s are not this diagnosis.
  if (/decompos.{0,256}\b401\b.{0,256}invalid api key|decompos.{0,256}invalid api key.{0,256}\b401\b|decomposition-401-invalid-api-key/u.test(text)) return 'decomposition-401-invalid-api-key';
  if (input.providerErrorCategory === 'credential') return 'provider-credential-failure';
  return 'unknown';
}

/** Extract child attempt metadata without carrying untrusted child/provider text into the stop artifact. */
export function runStopChildAttempts(entries: readonly RunLedgerEntry[], classify: (values: readonly unknown[]) => RunStopReasonCode = () => 'unknown'): RunStopChildAttempt[] {
  const attempts: RunStopChildAttempt[] = [];
  const attemptByJob = new Map<string, number>();
  for (const entry of entries) {
    const data = entry.data;
    if (entry.event === 'pod-oom-retry-intent') {
      if (typeof data.job === 'string' && Number.isSafeInteger(data.attempt) && typeof data.attempt === 'number') attemptByJob.set(data.job, data.attempt);
      continue;
    }
    if (entry.event !== 'pod-child-evidence') continue;
    const childRunId = safeRunStopFact(data.childRunId);
    const childResult = data.childResult && typeof data.childResult === 'object' && !Array.isArray(data.childResult) ? data.childResult as Record<string, unknown> : {};
    const pod = data.podTermination && typeof data.podTermination === 'object' && !Array.isArray(data.podTermination) ? data.podTermination as Record<string, unknown> : {};
    const text = [childResult.error, data.childEvidence, entry.data].filter((value) => value !== undefined);
    const stage = safeRunStopFact(childResult.stage);
    const exitCode = safeRunStopFact(pod.exitCode);
    const childOutcome = typeof childResult.ok === 'boolean' ? (childResult.ok ? 'completed' : 'failed')
      : typeof exitCode === 'number' ? (exitCode === 0 ? 'completed' : 'failed') : UNKNOWN;
    const job = safeRunStopFact(data.job);
    attempts.push({ childRunId, job, attempt: typeof job === 'string' ? attemptByJob.get(job) ?? UNKNOWN : UNKNOWN,
      stage, outcome: childOutcome, exitCode, reasonCode: classify(text) });
  }
  return attempts.slice(-8);
}

/** Join the final outcome to the latest recorded child attempt; missing fields stay explicit unknowns. */
export function buildRunStopTerminalEvidence(input: {
  stage: unknown;
  node: unknown;
  outcome: unknown;
  detail?: unknown;
  terminationReason?: unknown;
  providerErrorCategory?: unknown;
  entries: readonly RunLedgerEntry[];
}): Omit<RunStopTerminalEvidence, 'detailArtifact'> {
  const observedText = input.entries
    .filter((entry) => entry.event === 'pod-child-evidence' || entry.event.includes('decomposition'))
    .map((entry) => {
      try { return `${entry.event} ${JSON.stringify(entry.data)}`.slice(0, 24_000); } catch { return ''; }
    }).filter(Boolean);
  const classify = (values: readonly unknown[]) => classifyRunStopReason({
    observedText: values.map((value) => typeof value === 'string' ? value : (() => { try { return JSON.stringify(value); } catch { return ''; } })()),
  });
  const childAttempts = runStopChildAttempts(input.entries, classify);
  const current = childAttempts.at(-1);
  const classified = classifyRunStopReason({ detail: input.detail, terminationReason: input.terminationReason,
    providerErrorCategory: input.providerErrorCategory, observedText: observedText.slice(-1) });
  const reasonCode = classified !== 'unknown' ? classified : current?.reasonCode ?? 'unknown';
  return {
    childRunId: current?.childRunId ?? UNKNOWN,
    job: current?.job ?? UNKNOWN,
    attempt: current?.attempt ?? UNKNOWN,
    stage: safeRunStopFact(input.stage),
    node: safeRunStopFact(input.node),
    outcome: safeRunStopFact(input.outcome),
    exitCode: current?.exitCode ?? UNKNOWN,
    reasonCode,
    childAttempts,
  };
}

export function isRunStopClass(value: unknown): value is RunStopClass {
  return typeof value === 'string' && (RUN_STOP_CLASSES as readonly string[]).includes(value);
}

/** 원 로그 꼬리가 아니라 «한 줄»로 — 첫 비어 있지 않은 줄 · ANSI 제거 · 공백 접기 · ≤120자(코드 포인트). */
export function boundRunStopCause(raw: string): string {
  // eslint-disable-next-line no-control-regex
  const plain = raw.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '').replace(/[\x00-\x08\x0b-\x1f\x7f]/g, (c) => (c === '\r' ? '\n' : ' '));
  const first = plain.split('\n').map((line) => line.replace(/\s+/g, ' ').trim()).find((line) => line.length > 0) ?? '';
  return Array.from(first).slice(0, RUN_STOP_CAUSE_MAX).join('') || 'stop reason unclassified';
}

/** 병합 보류 사유 → 닫힌 목록. 모르면 `unclassified`. */
export function classifyMergeHoldStop(mergeReason: string | undefined): RunStopClass {
  const reason = mergeReason ?? '';
  const graphClass = classifyStopReasonFromGraph(reason);
  if (graphClass) return graphClass;
  if (reason.startsWith('main-sync') || reason === 'default-branch-unresolved') return 'main-sync';
  if (reason === 'required-evidence-uncovered') return 'evidence-uncovered';
  if (reason === 'no-review-provider') return 'no-review-provider';
  if (reason.startsWith('review-budget')) return 'review-budget-exhausted';
  if (reason === 'review-must-fix' || reason === 'review-warn-with-must-fix') return 'review-repeat';
  if (reason.startsWith('review-diff') || reason === 'no-real-review') return 'review-out-of-scope';
  return 'unclassified';
}

/** Pod exit 분류 사유 → 닫힌 목록. `stage` 가 호스트 재게이트 실패(`host-regate-failed`)면 `gate-failed`, 인자가 없으면 지금과 똑같이. */
export function classifyPodExitStop(reason: string | undefined, stage?: string): RunStopClass {
  if (stage === 'host-regate-failed') return 'gate-failed';
  switch (reason) {
    case 'pod-failure': case 'pod-error': case 'OOMKilled': case 'ENOBUFS': case 'signal': return 'pod-died';
    case 'no-launch': return 'launch-failed';
    default: return 'unclassified';
  }
}

const SCOPE_BLOCKED_TEXT = /\bscope[-_ ]?blocked\b|\bscope[-_ ]?stop[-_ ]?contradiction\b|\bstop[-_ ]?if[-_ ]?out[-_ ]?of[-_ ]?list\b|(?:outside|out\s+of)[^.\n]*(?:target\s*(?:paths?|files?)|file\s*list|listed\s*(?:paths?|files?))|(?:목록|대상\s*(?:경로|파일)|허용\s*(?:목록|파일))\s*(?:밖|외)/iu;

/** Suggested next move when a zero-change run is blocked by a scope / file-list clause. */
export function scopeBlockedNextMove(missingTargets: readonly string[] = []): string {
  return missingTargets.length > 0
    ? `Add missing wiring target(s) (${missingTargets.join(', ')}) to 대상 경로 or relax the stop-if-out-of-list clause before relaunching`
    : 'Expand 대상 경로 to include blocked wiring targets or relax the stop-if-out-of-list clause before relaunching';
}

/** True when a zero-change blocked run matches a scope-stop contradiction or explicit out-of-list block. */
export function isZeroChangeScopeBlocked(input: {
  readonly completionDisposition?: string;
  readonly worktreeClean?: boolean;
  readonly changedFileCount?: number;
  readonly outOfScopeCount?: number;
  readonly errorCode?: string;
  readonly detail?: string;
  readonly terminationReason?: string;
  readonly cause?: string;
  readonly goalText?: string;
}): boolean {
  const zeroChanges = input.completionDisposition === 'completed-without-changes'
    || input.worktreeClean === true
    || input.changedFileCount === 0
    || input.errorCode === 'SCOPE_BLOCKED'
    || input.errorCode === 'SCOPE_STOP_CONTRADICTION';
  if (!zeroChanges) return false;
  if (input.goalText && detectScopeStopContradiction(input.goalText).contradicted) return true;
  if (typeof input.outOfScopeCount === 'number' && input.outOfScopeCount > 0) return true;
  return [input.errorCode, input.detail, input.terminationReason, input.cause]
    .some((text) => typeof text === 'string' && SCOPE_BLOCKED_TEXT.test(text));
}

/** Classify a failed zero-change orchestrator job blocked on scope as `scope-blocked` with a suggested next move. */
export function classifyZeroChangeBlockedJob(result: {
  readonly taskId: string;
  readonly status: string;
  readonly stage?: string | null;
  readonly completionDisposition?: string;
  readonly error?: { readonly code?: string; readonly message?: string };
  readonly feature?: string;
  readonly prNumber?: number | null;
  readonly prUrl?: string | null;
}): {
  readonly taskId: string;
  readonly stage: string | null;
  readonly kind: 'scope-blocked';
  readonly action: 'needs-human';
  readonly nextMove: string;
  readonly errorCode: string;
} | null {
  if (result.status !== 'failed' || result.prNumber || result.prUrl) return null;
  if (!isZeroChangeScopeBlocked({
    completionDisposition: result.completionDisposition,
    errorCode: result.error?.code,
    detail: result.error?.message,
    goalText: result.feature,
  })) return null;
  const missingTargets = result.feature ? detectScopeStopContradiction(result.feature).missingWiringTargets : [];
  return {
    taskId: result.taskId,
    stage: result.stage ?? null,
    kind: 'scope-blocked',
    action: 'needs-human',
    nextMove: scopeBlockedNextMove(missingTargets),
    errorCode: result.error?.code ?? 'SCOPE_BLOCKED',
  };
}

/** Terminal implementation failures are classified only after the inner repair/round budget has ended. */
export function classifyTerminalHarnessFailure(input: {
  stage: string;
  cause?: string;
  mergeReason?: string;
  abandonedClassification?: string;
  /** The child's own end (seams resolveCompletionDisposition) — `completed-without-changes` = it declared done and changed nothing. */
  completionDisposition?: string;
  providerErrorCategory?: string;
  supervisorVerdict?: string;
  worktreeClean?: boolean;
  goalText?: string;
}): RunStopClass {
  const graphClass = classifyStopReasonFromGraph(input.cause ?? input.mergeReason ?? '');
  if (graphClass) return graphClass;
  if (input.abandonedClassification === 'implement-aborted') return 'implement-aborted';
  if (input.abandonedClassification === 'out-of-scope-held') return 'out-of-scope-held';
  if (isZeroChangeScopeBlocked({
    completionDisposition: input.completionDisposition,
    worktreeClean: input.worktreeClean,
    cause: input.cause,
    goalText: input.goalText,
  })) return 'scope-blocked';
  if (input.providerErrorCategory === 'credential' || input.providerErrorCategory === 'provider-auth-missing') return 'provider-auth-missing';
  if (input.providerErrorCategory === 'provider-unavailable') return 'provider-unavailable';
  if (input.mergeReason === 'release-path-hold') return 'merge-held-release-path';
  if (input.mergeReason === 'pr-guard-failed') return 'pr-guard-failed';
  if (input.mergeReason === 'gate-unmeasured') return 'gate-unmeasured';
  if (input.mergeReason) return classifyMergeHoldStop(input.mergeReason);
  if (input.providerErrorCategory === 'credential' || input.abandonedClassification === 'credential-failure') return 'launch-failed';
  // FLEET-NO-CHANGE-IS-FAILURE / FLEET-IMPL-POD-DIED-EARLY: a child that declared completion with no change did not die —
  // it stopped working (12-09: 40/40 supply capsules «변경 없이 완료 검증» were filed as pod-died). Only a report deficit
  // without that disposition stays the substrate's.
  if (input.abandonedClassification === 'report-deficit') return input.completionDisposition === 'completed-without-changes' ? RUN_NO_PROGRESS_CLASS : 'pod-died';
  if (input.stage === 'gate-failed') return 'gate-failed';
  if (input.stage === 'review-blocked' || input.stage === 'no-changes' || input.supervisorVerdict === 'UNCONVERGEABLE') return 'review-repeat';
  if (input.stage === 'merge-conflict') return 'main-sync';
  if (input.stage === 'timed-out') return 'pod-died';
  return 'unclassified';
}

/** Exact reason vocabulary declared by heal graph overlays; unknown phrases remain unclassified. */
export function classifyStopReasonFromGraph(reason: string): RunStopClass | undefined {
  const normalized = reason.trim().toLowerCase();
  if (!normalized) return undefined;
  if (/\bscope[-_ ]?blocked\b/.test(normalized)) return 'scope-blocked';
  try {
    for (const overlay of loadGraphOverlays(defaultOverlaysDir()).overlays) {
      for (const [phrase, cls] of Object.entries(overlay.reasonMap ?? {})) {
        const escaped = phrase.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        if (new RegExp(`(^|[^a-z0-9])${escaped}([^a-z0-9]|$)`).test(normalized) && isRunStopClass(cls)) return cls;
      }
    }
  } catch { /* malformed or unavailable graph declarations are not classifier evidence */ }
  return undefined;
}

/** 이 프로세스에서 stop 을 이미 쓴 런 — 한 런이 두 자리(예: draft PR 실패 ⊕ aborted)에서 두 줄을 쓰지 않게. */
const recordedThisProcess = new Set<string>();
const RECORDED_MAX = 4096;

/** 이 프로세스가 그 런에 stop 을 이미 썼나(원장 재독 없이 · 같은 프로세스 안 중복 방지용). */
export function runStopRecorded(runId: string): boolean {
  return recordedThisProcess.has(runId);
}

/** 런 시작 때 부른다 — 같은 runId 로 다시 도는 런(재시도·시험)이 지난 판의 표시에 막히지 않게. */
export function forgetRunStop(runId: string): void {
  recordedThisProcess.delete(runId);
}

/** 주입 writer 의 반환값이 «원장에 남은 이 runId 의 stop 줄»인가 — 계약이 void 라 형태로만 판별한다. */
function isWrittenRunStopLine(value: unknown, runId: string): value is RunLedgerEntry {
  if (typeof value !== 'object' || value === null) return false;
  const line = value as RunLedgerEntry;
  return line.runId === runId && line.event === RUN_STOP_EVENT;
}

/**
 * Stop 줄 적립 — 런 원장 잠금 «아래에서» 원장을 다시 읽어 그 runId 의 stop 줄이 이미 있으면
 * 새 줄을 적립하지 않고 기존 줄을 돌려준다: 카드 쓰기 전에 사망해 원장에만 stop 이 남은 뒤
 * 오는 별도 프로세스 재시도(15분 창)가 같은 runId 에 두 번째 stop 을 쌓지 않는다(JUD-B #119237/#119258).
 * «더하기만» 계약 유지 — 기존 줄·관측은 되돌리지 않는다. 기각이 아니라 기존 줄 반환이라
 * recordRunStop 재시도의 TA_STOP_FAILED_EVENT churn 을 만들지 않는다.
 */
export function appendRunStopEntryOnce(entry: RunLedgerEntry, dir = runLedgerDir()): RunLedgerEntry {
  const outcome = appendRunLedgerEntryChecked<RunLedgerEntry>(entry.runId, (existing) => {
    const prior = existing?.find((row) => row.event === RUN_STOP_EVENT) ?? null;
    return prior ? { append: false, result: prior } : { append: true, entry };
  }, dir);
  return outcome.result ?? entry;
}

/** 멈춘 런에 stop 한 줄을 더한다 — 기존 관측은 바꾸지 않는다. 쓴 줄을 돌려준다. 기본 기록기(appendRunStopEntryOnce)는 같은 runId 의 기존 stop 줄을 재적립하지 않는다. */
export function recordRunStop(input: RunStopInput, write: RunLedgerWriter = appendRunStopEntryOnce): RunLedgerEntry {
  const base: Omit<RunStopRecord, 'terminalEvidence'> = {
    class: isRunStopClass(input.class) ? input.class : 'unclassified',
    ...(input.site ? { site: input.site } : {}),
    cause: boundRunStopCause(input.cause),
    evidenceRef: input.evidenceRef,
    nextMove: input.nextMove,
    ...(input.childEvidence ? { childEvidence: input.childEvidence } : {}),
    ...(input.terminationReason ? { terminationReason: input.terminationReason } : {}),
  };
  const terminalEvidence = writeTerminalEvidenceArtifact(input, base);
  const record: RunStopRecord = { ...base, ...(terminalEvidence ? { terminalEvidence } : {}) };
  const entry: RunLedgerEntry = {
    timestamp: new Date().toISOString(), runId: input.runId, event: RUN_STOP_EVENT,
    data: { ...record },
    ...(input.goalId ? { goalId: input.goalId } : {}),
    ...input.shardIdentity,
  };
  // 기록기가 돌려준 «원장에 실제로 남은 줄»을 쓴다: 기본 기록기(appendRunStopEntryOnce)는 재시도가
  // 기존 stop 줄과 겹칠 때 새 줄을 적립하지 않고 그 기존 줄을 돌려준다. 그때 반환값·listener 에도
  // 그 원장 줄이 사실로 전달돼야 한다 — 원장에 없는 새 entry 가 새 사실처럼 흘러나가면 안 된다(JUD-B #119409).
  // 주입 writer 의 반환값은 계약상 void 이므로 runId+stop 줄 형태일 때만 원장 줄로 삼는다.
  const written: unknown = write(entry);
  const settled = isWrittenRunStopLine(written, input.runId) ? written : entry;
  if (recordedThisProcess.size >= RECORDED_MAX) recordedThisProcess.clear();
  recordedThisProcess.add(input.runId);
  for (const listener of runStopListeners) {
    try { listener(settled); } catch { /* wake consumers cannot change run outcome */ }
  }
  try {
    debug.log('self-implement.run-stop', 'cause-classified', { runId: input.runId, terminalEvidence });
    debug.log('self-implement.run-stop', 'recorded', { runId: input.runId, site: input.site ?? null, ...record, requestedClass: input.class ?? null });
  } catch { /* observation is fail-soft */ }
  return settled;
}

/** 원장 항목이 stop 줄이면 그 레코드를 돌려준다(STOP-AUTOHEAL 소비용). */
export function readRunStopRecord(entry: RunLedgerEntry): RunStopRecord | undefined {
  if (entry.event !== RUN_STOP_EVENT) return undefined;
  const data = entry.data as Partial<RunStopRecord>;
  if (typeof data.cause !== 'string' || typeof data.evidenceRef !== 'string' || typeof data.nextMove !== 'string') return undefined;
  return { class: isRunStopClass(data.class) ? data.class : 'unclassified', cause: data.cause, evidenceRef: data.evidenceRef, nextMove: data.nextMove,
    ...(typeof data.site === 'string' ? { site: data.site } : {}),
    ...(data.childEvidence ? { childEvidence: data.childEvidence } : {}),
    ...(data.terminationReason === 'pod-job-failed' ? { terminationReason: data.terminationReason } : {}),
    ...(data.terminalEvidence && typeof data.terminalEvidence === 'object' ? { terminalEvidence: data.terminalEvidence as RunStopTerminalEvidence } : {}) };
}
