import { beforeAll, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { boundRunStopCause, buildRunStopTerminalEvidence, classifyMergeHoldStop, classifyPodExitStop, classifyRunStopReason, classifyStopReasonFromGraph, classifyTerminalHarnessFailure, onRunStop, readRunStopRecord, recordRunStop, runStopChildAttempts, runStopRecorded, RUN_STOP_CLASSES } from './run-stop.js';
import { debug } from '../debug/log.js';
import { spyOn } from 'bun:test';
import type { RunLedgerEntry } from './run-ledger.js';
import { podChildEvidenceLedgerRow } from '../task-orchestrator/surfaces/pod-failure-reason.js';

// Warm the module before test bodies so a slow cold import cannot spill into the next test.
beforeAll(async () => { await import('./stop-autoheal.js'); }, 30_000);

describe('recordRunStop', () => {
  test('appends one stop with a closed class and preserves earlier entries', () => {
    const prior: RunLedgerEntry = { runId: 'run-test', event: 'merge-decision', data: { reason: 'no-auto-flag' } };
    const entries = [prior];
    recordRunStop({ runId: 'run-test', class: 'main-sync', cause: 'merge held: main-sync-conflict-unresolved', evidenceRef: 'run-ledger:run-test:merge-decision', nextMove: 'Review merge decision' }, (entry) => entries.push(entry));
    expect(entries).toHaveLength(2);
    expect(entries[0]).toBe(prior);
    expect(entries[1]).toMatchObject({ runId: 'run-test', event: 'stop', data: { class: 'main-sync', cause: 'merge held: main-sync-conflict-unresolved', evidenceRef: 'run-ledger:run-test:merge-decision', nextMove: 'Review merge decision' } });
    expect(RUN_STOP_CLASSES).toEqual(['env-unrelated', 'main-sync', 'pod-died', 'pod-vanished', 'review-repeat', 'review-out-of-scope', 'review-budget-exhausted', 'scope-escape', 'scope-blocked', 'evidence-uncovered', 'fabric', 'launch-failed', 'gate-failed', 'implement-aborted', 'out-of-scope-held', 'provider-auth-missing', 'provider-unavailable', 'merge-held-release-path', 'pr-guard-failed', 'gate-unmeasured', 'no-review-provider', 'no-progress', 'unclassified']);
  });

  test('unknown class is unclassified; cause is one line at most 120 characters without truncation marker', () => {
    const entries: RunLedgerEntry[] = [];
    recordRunStop({ runId: 'run-test', class: 'invented', cause: `reason\n생략] ${'x'.repeat(200)}\rraw`, evidenceRef: 'run-ledger:run-test:implemented', nextMove: 'Inspect evidence' }, (entry) => entries.push(entry));
    expect(entries).toHaveLength(1);
    expect(entries[0]!.data.class).toBe('unclassified');
    const cause = entries[0]!.data.cause as string;
    expect(Array.from(cause).length).toBeLessThanOrEqual(120);
    expect(cause).toBe('reason');
    expect(cause).not.toMatch(/[\r\n]|생략\]/);
  });

  test('long single-line causes are capped without appending a truncation suffix', () => {
    const entries: RunLedgerEntry[] = [];
    recordRunStop({ runId: 'run-test', cause: 'x'.repeat(250), evidenceRef: 'ledger', nextMove: 'Inspect' }, (entry) => entries.push(entry));
    expect(entries[0]!.data.cause).toBe('x'.repeat(120));
    expect(entries[0]!.data.class).toBe('unclassified');
  });

  test('cause never carries a raw log tail: ANSI stripped, first non-empty line only', () => {
    const tail = ['', '\x1b[31merror: unknown option --bogus\x1b[0m', ...Array.from({ length: 50 }, (_, i) => `    at frame${i} (file.ts:${i})`)].join('\n');
    expect(boundRunStopCause(tail)).toBe('error: unknown option --bogus');
    expect(boundRunStopCause('')).toBe('stop reason unclassified');
  });

  test('classifiers map known reasons into the closed list and the rest to unclassified', () => {
    const reasonCases = [
      ['implement aborted', 'implement-aborted'], ['Out-of-scope edits held', 'out-of-scope-held'],
      ['grok login XAI key provider-auth-missing', 'provider-auth-missing'], ['openrouter_unavailable', 'provider-unavailable'],
      ['release-path-hold', 'merge-held-release-path'], ['pr-guard-failed', 'pr-guard-failed'], ['SSH rc255 gate-unmeasured', 'gate-unmeasured'],
    ] as const;
    for (const [reason, expected] of reasonCases) expect(classifyStopReasonFromGraph(reason)).toBe(expected);
    expect(classifyStopReasonFromGraph('OOMKilled')).toBe('pod-died');
    expect(classifyStopReasonFromGraph('OOM')).toBe('pod-died');
    expect(classifyStopReasonFromGraph('room pressure')).toBeUndefined();
    expect(classifyMergeHoldStop('main-sync-conflict-unresolved')).toBe('main-sync');
    expect(classifyMergeHoldStop('required-evidence-uncovered')).toBe('evidence-uncovered');
    expect(classifyMergeHoldStop('no-review-provider')).toBe('no-review-provider');
    expect(classifyMergeHoldStop('review-must-fix')).toBe('review-repeat');
    expect(classifyMergeHoldStop('review-warn-with-must-fix')).toBe('review-repeat');
    expect(classifyMergeHoldStop('review-budget-exhausted')).toBe('review-budget-exhausted');
    expect(classifyMergeHoldStop('no-real-review')).toBe('review-out-of-scope');
    expect(classifyMergeHoldStop('something-new')).toBe('unclassified');
    expect(classifyMergeHoldStop(undefined)).toBe('unclassified');
    expect(classifyPodExitStop('pod-failure')).toBe('pod-died');
    // 호스트 재게이트 실패 종료 — stage 둘째 인자가 있으면 gate-failed, 없으면 지금과 똑같이 pod-died.
    expect(classifyPodExitStop('pod-failure', 'host-regate-failed')).toBe('gate-failed');
    expect(classifyPodExitStop('OOMKilled')).toBe('pod-died');
    expect(classifyPodExitStop('no-launch')).toBe('launch-failed');
    expect(classifyPodExitStop('unknown')).toBe('unclassified');
  });

  test('HARNESS-HEAL-EXITS routes exhausted failure shapes into the existing prescription ladder', async () => {
    const cases = [
      [{ stage: 'aborted', abandonedClassification: 'report-deficit' }, 'pod-died', 'resume-from-salvage'],
      [{ stage: 'aborted', abandonedClassification: 'report-deficit', completionDisposition: 'completed-without-changes' }, 'no-progress', 'needs-owner'],
      [{ stage: 'gate-failed' }, 'gate-failed', 'needs-owner'],
      [{ stage: 'review-blocked', supervisorVerdict: 'EXTEND' }, 'review-repeat', 'needs-owner'],
      [{ stage: 'aborted', providerErrorCategory: 'credential', abandonedClassification: 'credential-failure' }, 'provider-auth-missing', 'switch-provider'],
      [{ stage: 'aborted', supervisorVerdict: 'UNCONVERGEABLE' }, 'review-repeat', 'needs-owner'],
      [{ stage: 'review-blocked', mergeReason: 'review-budget-exhausted' }, 'review-budget-exhausted', 'review-round-reauthor'],
    ] as const;
    const { pickAutohealAction } = await import('./stop-autoheal.js');
    for (const [failure, expectedClass, expectedAction] of cases) {
      const actualClass = classifyTerminalHarnessFailure(failure);
      expect(actualClass).toBe(expectedClass);
      expect(pickAutohealAction(actualClass).action).toBe(expectedAction);
    }
  });

  test('records the observation and remembers the run; readRunStopRecord round-trips the schema', () => {
    const log = spyOn(debug, 'log').mockImplementation(() => {});
    try {
      const runId = `run-stop-observe-${Date.now()}`;
      expect(runStopRecorded(runId)).toBe(false);
      const entry = recordRunStop({ runId, site: 'merge-hold', class: 'main-sync', cause: 'merge held: main-sync', evidenceRef: 'pr', nextMove: 'sync' }, () => {});
      expect(runStopRecorded(runId)).toBe(true);
      expect(log).toHaveBeenCalledWith('self-implement.run-stop', 'recorded', expect.objectContaining({ runId, site: 'merge-hold', class: 'main-sync' }));
      expect(readRunStopRecord(entry)).toEqual({ class: 'main-sync', site: 'merge-hold', cause: 'merge held: main-sync', evidenceRef: 'pr', nextMove: 'sync' });
      expect(readRunStopRecord({ runId, event: 'merge-decision', data: {} })).toBeUndefined();
    } finally { log.mockRestore(); }
  });

  test('SELFIMPL-STOP-CAUSE-EVIDENCE keeps retry attempts, classifies known causes, and writes only allowlisted artifact facts', () => {
    const secret = 'sk-live-do-not-persist';
    const childEvidenceEntry = (childRunId: string, stage: string, error: string, exitCode: number): RunLedgerEntry => ({
      runId: 'run-parent', event: 'pod-child-evidence', data: podChildEvidenceLedgerRow({
        childRunId, job: 'job-retry', state: 'complete',
        result: { stage, ok: false, error, childEvidence: { terminalReason: stage } },
        podTermination: { job: 'job-retry', path: 'result-marker', observedAt: '2026-10-30T00:00:00.000Z', jobLookup: 'ok', jobUid: 'job-uid',
          jobConditionReason: 'unknown', activeDeadlineSeconds: 'unknown', deadlineExceeded: 'unknown', podLookup: 'terminated',
          containerReason: 'Error', exitCode, finishedAt: '2026-10-30T00:00:00.000Z', oomKilled: false },
      })!,
    });
    const ledger: RunLedgerEntry[] = [
      childEvidenceEntry('run-child-first', 'implement', `tdd-evidence-missing ${secret}`, 1),
      { runId: 'run-parent', event: 'pod-oom-retry-intent', data: { attempt: 2, fromChildRunId: 'run-child-first', job: 'job-retry' } },
      childEvidenceEntry('run-child-retry', 'decompose', `401 invalid api key ${secret}`, 1),
    ];
    const classify = (values: readonly unknown[]) => classifyRunStopReason({ observedText: values.map((value) => typeof value === 'string' ? value : JSON.stringify(value)) });
    const attempts = runStopChildAttempts(ledger, classify);
    expect(attempts).toMatchObject([
      { childRunId: 'run-child-first', job: 'job-retry', attempt: 'unknown', stage: 'implement', outcome: 'failed', exitCode: 1, reasonCode: 'tdd-evidence-missing' },
      { childRunId: 'run-child-retry', job: 'job-retry', attempt: 2, stage: 'decompose', outcome: 'failed', exitCode: 1, reasonCode: 'decomposition-401-invalid-api-key' },
    ]);
    expect(classifyRunStopReason({ terminationReason: 'goal-only-rework-exhausted' })).toBe('goal-only-same-cell');
    expect(classifyRunStopReason({ observedText: ['unrelated same-cell PR detail'] })).toBe('unknown');
    expect(classifyRunStopReason({ observedText: ['generic 401 invalid api key'] })).toBe('unknown');
    const terminalEvidence = buildRunStopTerminalEvidence({ stage: 'aborted', node: 'implement', outcome: 'abandoned', entries: ledger });
    expect(terminalEvidence).toMatchObject({ childRunId: 'run-child-retry', job: 'job-retry', attempt: 2, stage: 'aborted', node: 'implement', outcome: 'abandoned', exitCode: 1, reasonCode: 'decomposition-401-invalid-api-key' });
    expect(buildRunStopTerminalEvidence({ stage: 'aborted', node: 'unknown', outcome: 'abandoned', entries: [] })).toMatchObject({ childRunId: 'unknown', job: 'unknown', attempt: 'unknown', exitCode: 'unknown', reasonCode: 'unknown' });

    let artifactPath = '';
    let artifact: Buffer = Buffer.alloc(0);
    const runId = `run-stop-evidence-test-${Date.now()}`;
    const entry = recordRunStop({ runId, class: 'implement-aborted', cause: 'terminal failure', evidenceRef: `run-ledger:${runId}:aborted`, nextMove: 'inspect',
      terminalEvidence,
      writeEvidenceArtifact: (path, bytes) => { artifactPath = path; artifact = bytes; },
    }, () => {});
    const persisted = readRunStopRecord(entry)!;
    expect(persisted.terminalEvidence?.detailArtifact).toMatchObject({ path: artifactPath, byteLength: artifact.byteLength, sha256: createHash('sha256').update(artifact).digest('hex') });
    expect(artifact.toString('utf8')).not.toContain(secret);
    expect(artifact.toString('utf8')).toContain('decomposition-401-invalid-api-key');
    expect(persisted.terminalEvidence?.childRunId).toBe('run-child-retry');
  });
});

// ── RUN-STOP-ONE-LINE — 실패 먼저: 수리 전엔 이 아래 시험이 빨강이다(JUD-B #119237/#119258 · PR #39400). ──

describe('recordRunStop — 한 런의 stop 줄은 정확히 하나(재시도는 기존 줄)', () => {
  test('죽은 프로세스가 적립한 stop 뒤 별도 프로세스 재시도는 두 번째 줄을 적립하지 않는다', () => {
    // 재현: 카드 쓰기 전 사망으로 원장에만 stop 이 남은 뒤, 15분 창의 별도 프로세스 재시도 —
    // runStopRecorded Set 은 프로세스 로컬이라 재시도 프로세스에는 비어 있다.
    const root = mkdtempSync(join(tmpdir(), 'run-stop-one-line-'));
    const priorStateDir = process.env.ELANOUS_STATE_DIR;
    process.env.ELANOUS_STATE_DIR = root;
    try {
      const runId = 'run-0f1e2d3c-4b5a-4968-8d7e-6f5a4b3c2d1e';
      const ledgerDir = join(root, 'run-ledger');
      mkdirSync(ledgerDir, { recursive: true });
      const ledgerPath = join(ledgerDir, `${runId}.jsonl`);
      const priorLine: RunLedgerEntry = {
        timestamp: '2026-11-21T04:43:44.698Z', runId, event: 'stop',
        data: {
          class: 'unclassified',
          cause: '15분 무진척 회수 — 정확 runId stop(unclassified)',
          evidenceRef: `run-ledger:${runId}:stop`,
          nextMove: '칸 skip-note 확인 — 사람/판정부가 재발사 여부를 판단',
        },
      };
      writeFileSync(ledgerPath, `${JSON.stringify(priorLine)}\n`);
      expect(runStopRecorded(runId)).toBe(false); // 재시도 프로세스 — 이 프로세스 Set 은 비어 있다.
      const retry = recordRunStop({
        runId, class: 'unclassified', site: 'launch-result-loop',
        cause: '15분 무진척 회수 — 정확 runId stop(unclassified)',
        evidenceRef: `run-ledger:${runId}:stop`,
        nextMove: '칸 skip-note 확인 — 사람/판정부가 재발사 여부를 판단',
      });
      const stopLines = readFileSync(ledgerPath, 'utf8').split('\n').filter(Boolean)
        .map((line) => JSON.parse(line) as RunLedgerEntry)
        .filter((entry) => entry.event === 'stop');
      expect(stopLines).toHaveLength(1); // 수리 전: 재적립돼 2줄 — 빨강
      expect(retry).toMatchObject({ runId, event: 'stop' });
      expect(runStopRecorded(runId)).toBe(true);
    } finally {
      if (priorStateDir === undefined) delete process.env.ELANOUS_STATE_DIR;
      else process.env.ELANOUS_STATE_DIR = priorStateDir;
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('재시도 중복 stop — 반환값·listener는 원장에 남은 기존 줄과 일치(원장에 없는 새 사실 전달 금지 · JUD-B #119409)', () => {
    // 재현: 원장에 stop 줄이 이미 남아 있는데 class/cause가 다른 별도 프로세스 재시도가 왔다 —
    // 반환값·live listener 도 «원장에 실제로 남은 줄»이어야 한다. 수리 전엔 이 아래가 빨강이다.
    const root = mkdtempSync(join(tmpdir(), 'run-stop-settled-line-'));
    const priorStateDir = process.env.ELANOUS_STATE_DIR;
    process.env.ELANOUS_STATE_DIR = root;
    const observed: RunLedgerEntry[] = [];
    const unsubscribe = onRunStop((entry) => observed.push(entry));
    try {
      const runId = 'run-2b3c4d5e-6f7a-4988-8b9c-1d2e3f4a5b6c';
      const ledgerDir = join(root, 'run-ledger');
      mkdirSync(ledgerDir, { recursive: true });
      const ledgerPath = join(ledgerDir, `${runId}.jsonl`);
      const priorLine: RunLedgerEntry = {
        timestamp: '2026-11-21T04:43:44.698Z', runId, event: 'stop',
        data: {
          class: 'pod-died',
          cause: '첫 stop — 카드 쓰기 전 프로세스 사망',
          evidenceRef: `run-ledger:${runId}:stop`,
          nextMove: '칸 skip-note 확인 — 사람/판정부가 재발사 여부를 판단',
        },
      };
      writeFileSync(ledgerPath, `${JSON.stringify(priorLine)}\n`);
      expect(runStopRecorded(runId)).toBe(false);
      const retry = recordRunStop({
        runId, class: 'unclassified', site: 'launch-result-loop',
        cause: '재시도 사실 — 원장 줄과 다른 class/cause',
        evidenceRef: `run-ledger:${runId}:stop`,
        nextMove: '칸 skip-note 확인 — 사람/판정부가 재발사 여부를 판단',
      });
      expect(retry).toEqual(priorLine); // 수리 전: 재시도의 새 entry 가 반환돼 빨강
      expect(observed).toEqual([priorLine]); // 수리 전: listener 에 새 entry 가 전달돼 빨강
      expect(readRunStopRecord(retry)?.class).toBe('pod-died'); // 원장 줄이므로 class 도 기존 값
    } finally {
      unsubscribe();
      if (priorStateDir === undefined) delete process.env.ELANOUS_STATE_DIR;
      else process.env.ELANOUS_STATE_DIR = priorStateDir;
      rmSync(root, { recursive: true, force: true });
    }
  });
});
