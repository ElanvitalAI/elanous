// SI-POD-STAGES-SPLIT (0.4.12 P1): mechanical split of Pod log/result parsing, timing,
// repair exit-code / export parsing, salvage parsing, cost rollup, and PR-open failure extraction
// from self-implement-pod.ts.
import { debug, redactSecretText } from '../../../debug/log.js';

/** Record the source-stage IO marker emitted by podSourceScript. */
export function recordPodSourceIoSummary(
  logs: string,
  job: string,
  runId: string | null | undefined,
  runIdSource: 'explicit-child-id' | 'pod-launch-child-run-id',
  log: typeof debug.log = (category, event, data, options) => debug.log(category, event, data, options),
  hostOriginCalls: number | null = 0,
): void {
  const ioSummary = /^ELANOUS_POD_SOURCE_IO (\{[^\r\n]+\})\r?$/m.exec(logs)?.[1];
  if (!ioSummary) return;
  try {
    const measured = JSON.parse(ioSummary) as Record<string, unknown>;
    const pushCounterReady = /^ELANOUS_POD_GIT_PUSH_COUNTER ready\r?$/m.test(logs);
    const pushCalls = (logs.match(/^ELANOUS_POD_GIT_PUSH_ATTEMPT\r?$/gm) ?? []).length;
    log('pod.source', 'io-summary', { job, runId, runIdSource, ...measured, hostOriginCalls,
      ...(pushCounterReady ? { pushCalls } : {}) });
  } catch (error) {
    log('pod.source', 'io-summary-invalid', { job, runId, runIdSource, reason: error instanceof Error ? error.message : String(error) }, { level: 'warn' });
  }
}

export type PodSourceAttemptOutcome = {
  classification: 'explicit-source-failure' | 'source-complete' | 'status-not-recorded';
  sourceStage: string | null;
  sourceKind: string | null;
  sourceVia: string | null;
  sourceStatus: string | null;
  baseSha: string | null;
  exitCode: number | null;
  failureCode: string | null;
};

/** Keep missing telemetry distinct from an observed source-stage failure. */
export function parsePodSourceAttemptOutcome(
  logs: string | null,
  fallback: { sourceKind?: string | null; baseSha?: string | null } = {},
): PodSourceAttemptOutcome {
  const resultLine = logs ? /^ELANOUS_POD_SOURCE_RESULT (\{[^\r\n]+\})\r?$/m.exec(logs)?.[1] : undefined;
  const result = resultLine ? (() => { try { return JSON.parse(resultLine) as Record<string, unknown>; } catch { return null; } })() : null;
  const explicitBaseFailure = !!logs && /^ELANOUS_POD_SOURCE_BASE_SHA_UNAVAILABLE [^\r\n]+\r?$/m.test(logs);
  const ioLine = logs ? /^ELANOUS_POD_SOURCE_IO (\{[^\r\n]+\})\r?$/m.exec(logs)?.[1] : undefined;
  const io = ioLine ? (() => { try { return JSON.parse(ioLine) as Record<string, unknown>; } catch { return null; } })() : null;
  const validString = (value: unknown): string | null => typeof value === 'string' && value.length > 0 ? value : null;
  const resultFailure = validString(result?.failureCode) ?? (explicitBaseFailure ? 'base-sha-unavailable' : null);
  const status = validString(result?.sourceStatus) ?? (io?.sourceStatus === 'complete' || io?.sourceStatus === 'incomplete' ? io.sourceStatus : null);
  return {
    classification: resultFailure || explicitBaseFailure ? 'explicit-source-failure' : status === 'complete' ? 'source-complete' : 'status-not-recorded',
    sourceStage: validString(result?.sourceStage) ?? (explicitBaseFailure ? 'base-sha' : null),
    sourceKind: validString(result?.sourceKind) ?? fallback.sourceKind ?? null,
    sourceVia: validString(result?.sourceVia) ?? validString(io?.sourceVia) ?? (/^ELANOUS_POD_SOURCE_VIA (image|mirror|github|bundle|min-sync)\r?$/m.exec(logs ?? '')?.[1] ?? null),
    sourceStatus: status,
    baseSha: validString(result?.baseSha) ?? fallback.baseSha ?? null,
    exitCode: typeof result?.exitCode === 'number' && Number.isInteger(result.exitCode) ? result.exitCode : null,
    failureCode: resultFailure,
  };
}

/** Select a timestamp for a DeadlineExceeded observation without making detector time look like Job completion. */
export function podJobFinishedTiming(input: {
  jobCreatedAt: string | null;
  jobCompletedAt: string | null;
  podFinishedAt: string | null;
  observedAt: string;
}): { finishedAt: string; finishedAtSource: 'job-completion' | 'pod-termination' | 'observed-at'; elapsedMs: number | null } {
  const valid = (value: string | null): value is string => typeof value === 'string' && Number.isFinite(Date.parse(value));
  const selected = valid(input.jobCompletedAt) ? { finishedAt: input.jobCompletedAt, finishedAtSource: 'job-completion' as const }
    : valid(input.podFinishedAt) ? { finishedAt: input.podFinishedAt, finishedAtSource: 'pod-termination' as const }
      : { finishedAt: input.observedAt, finishedAtSource: 'observed-at' as const };
  const elapsedMs = valid(input.jobCreatedAt) && Number.isFinite(Date.parse(selected.finishedAt))
    ? Math.max(0, Date.parse(selected.finishedAt) - Date.parse(input.jobCreatedAt)) : null;
  return { ...selected, elapsedMs };
}

/** A repair Pod succeeds only with a verified result/bundle, even if its child gate exited 1. */
export function repairPodExitCode(input: {
  state: string;
  repairCommitOnly: boolean;
  repairArtifactReady: boolean;
  disposition?: { stage?: string; ok?: boolean };
}): 0 | 1 {
  if (input.state !== 'complete') return 1;
  if (input.repairCommitOnly) return input.repairArtifactReady ? 0 : 1;
  return input.disposition?.stage !== 'host-regate-failed' && input.disposition?.ok !== false ? 0 : 1;
}

export function parsePodRepairExportEvidence(output: string): {
  exportExitCode: number | null;
  podExitCode: number | null;
  exported: boolean;
  reasonCode: 'none' | 'no-new-commit' | 'source-head-mismatch' | 'export-failed';
} | null {
  const outcomes = [
    ...[...output.matchAll(/^ELANOUS_POD_REPAIR_FAILED ([^\r\n]+)$/gm)].map((match) => ({ index: match.index!, failure: match[1]! })),
    ...[...output.matchAll(/^ELANOUS_POD_REPAIR_COMMIT ([1-9]\d*) ([0-9a-f]{40}) ([0-9a-f]{40})$/gm)].map((match) => ({ index: match.index!, failure: null })),
  ].sort((a, b) => a.index - b.index);
  const outcome = outcomes.at(-1);
  if (!outcome) return null;
  const podRc = [...output.matchAll(/__ELANOUS_POD_DONE__[^\r\n]*\brc=(\d+)/g)].at(-1)?.[1];
  const reasonCode = outcome.failure === null ? 'none' : outcome.failure === 'repair made no new commit' ? 'no-new-commit'
    : outcome.failure === 'source-head-mismatch' ? 'source-head-mismatch' : 'export-failed';
  const exported = outcome.failure === null;
  return {
    exportExitCode: exported ? 0 : reasonCode === 'source-head-mismatch' ? null : 1,
    podExitCode: podRc === undefined ? null : Number(podRc),
    exported,
    reasonCode,
  };
}

export type PodRowReprice = (u: {
  model: string;
  inputTokens: number;
  outputTokens: number;
  cacheReadInputTokens: number;
  cacheCreationInputTokens: number;
}) => { kind: string; usd?: number } | null;

export function podRowCost(r: Record<string, unknown>, reprice?: PodRowReprice): Record<string, unknown> {
  const calls = Number(r.calls ?? 0);
  const unknown = Number(r.unknownCostCalls ?? 0);
  const usdKnown = typeof r.usdKnown === 'number' ? r.usdKnown : 0;
  const included = Number(r.includedCalls ?? 0);
  if (calls > 0 && included >= calls) {
    return { kind: 'included', usd: 0, includedCalls: included, ...(typeof r.apiEquivalentUsd === 'number' ? { apiEquivalentUsd: r.apiEquivalentUsd } : {}) };
  }
  if (unknown === 0) return { kind: 'known', usd: usdKnown, unknownCostCalls: 0, ...(included ? { includedCalls: included } : {}) };
  const host = r.cacheCreationInputTokens === undefined || Number(r.cacheCreationUnmeasuredCalls ?? 0) > 0 ? undefined
    : reprice?.({
      model: String(r.model ?? ''),
      inputTokens: Number(r.inputTokens ?? 0),
      outputTokens: Number(r.outputTokens ?? 0),
      cacheReadInputTokens: Number(r.cacheReadInputTokens ?? 0),
      cacheCreationInputTokens: Number(r.cacheCreationInputTokens),
    });
  if (host && host.kind === 'known' && typeof host.usd === 'number') {
    return { kind: 'known', usd: host.usd, source: 'host-reprice', podUnknownCostCalls: unknown };
  }
  if (calls > 0 && unknown >= calls) return { kind: 'unknown', usd: null, unknownCostCalls: unknown };
  return { kind: 'partial', usd: usdKnown, unknownCostCalls: unknown };
}

const SALVAGE_LINE = /^ELANOUS_POD_SALVAGE (\S+) (\S+)$/;

/** Job 로그의 `ELANOUS_POD_SALVAGE <branch> <commit>` — 호스트가 거둘 브랜치. 접두가 salvage/ 가 아니면 버린다. */
export function parsePodSalvageLines(logs: string): Array<{ branch: string; commit: string }> {
  const out: Array<{ branch: string; commit: string }> = [];
  for (const line of logs.split('\n')) {
    const m = SALVAGE_LINE.exec(line.trim());
    if (!m || !m[1]!.startsWith('salvage/')) continue;
    out.push({ branch: m[1]!, commit: m[2]! });
  }
  return out;
}

/** 기존 Job 로그 소비 경로가 부르는 salvage 기록. 사람용 런 결과 줄에 붙일 브랜치 목록을 돌려준다. */
export function recordPodSalvage(
  logs: string,
  job: string,
  log: (category: string, event: string, data: Record<string, unknown>) => void = (c, e, d) => debug.log(c, e, d),
): string[] {
  const rows = parsePodSalvageLines(logs);
  for (const row of rows) log('self-implement.pod', 'salvage-pushed', { job, branch: row.branch, commit: row.commit });
  return rows.map((row) => row.branch);
}

export type PodPrOpenFailure = {
  childErrorTail: string;
  prFailureStage: 'pr-open-failed';
  prFailureSource: 'child-ledger' | 'terminal-result';
  blockingPrNumber?: number;
  candidateCardId?: string;
  blockingCardId?: string;
};

/** Preserve the actionable tail independently of the bounded human error. Never infer a card from a PR number. */
export function podPrOpenFailure(ledger: Record<string, unknown> | undefined | null, terminalError: string): PodPrOpenFailure | null {
  const ledgerError = typeof ledger?.error === 'string' ? ledger.error : '';
  if (!/draft PR 생성 실패|PR (?:gh|guard) 실패|same-cell reuse:/u.test(terminalError)) return null;
  const matchingLedger = ledgerError.length >= 20 && terminalError.includes(ledgerError);
  const source = terminalError || ledgerError;
  const sanitized = redactSecretText(source).replace(/\/home\/[^/\s]+\//gu, '~/');
  const tail = sanitized.split(/\r\n|\n|\r/u).filter(Boolean).at(-1) ?? sanitized;
  const terminalHasIds = /(?:blockers=|blockingPr=|candidateCardId=)/u.test(terminalError);
  const detail = `${terminalError}\n${matchingLedger ? ledgerError : ''}`;
  const blocker = /(?:blockers=|blockingPr=)\s*#?(\d+)(?::([A-Za-z0-9_-]{1,128}))?/u.exec(detail);
  const prNumber = blocker ? Number(blocker[1]) : null;
  const candidate = /candidateCardId=([A-Za-z0-9_-]{1,128})/u.exec(detail)?.[1];
  const card = blocker?.[2];
  return {
    childErrorTail: tail.slice(-240),
    prFailureStage: 'pr-open-failed',
    prFailureSource: terminalHasIds || !matchingLedger ? 'terminal-result' : 'child-ledger',
    ...(prNumber && Number.isSafeInteger(prNumber) ? { blockingPrNumber: prNumber } : {}),
    ...(candidate && candidate !== 'unknown' ? { candidateCardId: candidate } : {}),
    ...(card && card !== 'unknown' ? { blockingCardId: card } : {}),
  };
}
