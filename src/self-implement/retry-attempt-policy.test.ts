import { beforeAll, describe, expect, test } from 'bun:test';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { classifyRelaunchFailure, decideRetry, loadRetryAttemptPolicy, DEFAULT_MAX_CONSECUTIVE_SAME_CLASS, DEFAULT_MAX_RETRY_ATTEMPTS } from './retry-attempt-policy.js';

let executeDevSelfRun: typeof import('../self-dev/dev-cli.js').executeDevSelfRun;
beforeAll(async () => {
  ({ executeDevSelfRun } = await import('../self-dev/dev-cli.js'));
}, 30000);

describe('칸59 TA-RETRY-VISIBLE-NO-AUTO — decideRetry 판정표', () => {
  test('첫 재시도는 허용하고 attempt 1을 기록한다', () => {
    expect(decideRetry({ consecutiveSameClass: 0, attempt: 0, maxAttempts: 3 })) // 출처: #38740 — 칸59 판정표: maxAttempts 3 = 기본 절대 상한
      .toEqual({ action: 'allow', attempt: 1, reason: 'first-retry' });
  });

  test('같은 클래스 연속 2회면 halt-for-human (사람 판단 대기)', () => {
    const decision = decideRetry({ lastFailureClass: 'provider-error', consecutiveSameClass: 2, attempt: 1, maxAttempts: 3 }); // 출처: #38740 — 칸59 판정표: 연속 2회(기본 상한)·maxAttempts 3(기본 절대 상한)
    expect(decision.action).toBe('halt-for-human');
    expect(decision.attempt).toBe(2);
    expect(decision.reason).toBe('same-class:provider-errorx2');
  });

  test('다른 클래스로 바뀌면(연속 1회) 허용한다', () => {
    const decision = decideRetry({ lastFailureClass: 'credential-failure', consecutiveSameClass: 1, attempt: 2, maxAttempts: 3 }); // 출처: #38740 — 칸59 판정표: 클래스 전환해 연속 1회면 attempt 2·3에서도 허용
    expect(decision).toEqual({ action: 'allow', attempt: 3, reason: 'class:credential-failurex1' });
  });

  test('절대 상한 도달시 halt (maxAttempts)', () => {
    const decision = decideRetry({ lastFailureClass: 'provider-error', consecutiveSameClass: 1, attempt: 3, maxAttempts: 3 }); // 출처: #38740 — 칸59 판정표: attempt 3 = maxAttempts 3 절대 상한
    expect(decision.action).toBe('halt-for-human');
    expect(decision.attempt).toBe(3);
    expect(decision.reason).toBe('max-attempts:3/3');
  });

  test('maxConsecutiveSameClass 상향 시 연속 3회까지 허용한다', () => {
    const decision = decideRetry({
      lastFailureClass: 'implementation-deficit', consecutiveSameClass: 3, maxConsecutiveSameClass: 4, attempt: 2, maxAttempts: 6, // 출처: #38740 — 칸59 판정표: 상향 한도 경계(연속 4 허용·상한 6)
    });
    expect(decision.action).toBe('allow');
    expect(decision.attempt).toBe(3);
  });

  test('기본 한도 상수: 연속 2회 · 절대 상한 3', () => {
    expect(DEFAULT_MAX_CONSECUTIVE_SAME_CLASS).toBe(2); // 출처: #38740 — 칸59 기본값 고정: 연속 상한 2회
    expect(DEFAULT_MAX_RETRY_ATTEMPTS).toBe(3); // 출처: #38740 — 칸59 기본값 고정: 절대 상한 3회
  });

  test('정책 파일의 상한을 읽고 잘못된 상한은 거부한다', () => {
    const dir = mkdtempSync(join(tmpdir(), 'retry-policy-'));
    const path = join(dir, 'policy.yaml');
    try {
      writeFileSync(path, 'max_consecutive_same_class: 4\nmax_retry_attempts: 6\n');
      expect(loadRetryAttemptPolicy(path)).toEqual({ maxConsecutiveSameClass: 4, maxRetryAttempts: 6 }); // 출처: #38740 — 위 YAML fixture의 두 상한을 그대로 읽는지 검증
      writeFileSync(path, 'max_consecutive_same_class: 0\nmax_retry_attempts: 6\n');
      expect(() => loadRetryAttemptPolicy(path)).toThrow();
      writeFileSync(path, 'max_consecutive_same_class: 4\nmax_retry_attempts: 0\n');
      expect(() => loadRetryAttemptPolicy(path)).toThrow();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('classifyRelaunchFailure: stage 계열별 클래스 — 성공 라운드는 대상 아님', () => {
    expect(classifyRelaunchFailure({ stage: 'review-blocked' })).toBe('implementation-deficit');
    expect(classifyRelaunchFailure({ stage: 'provider-error' })).toBe('provider-error');
    expect(classifyRelaunchFailure({ stage: 'credential-missing' })).toBe('credential-failure');
    expect(classifyRelaunchFailure({})).toBeUndefined();
    expect(classifyRelaunchFailure({ ok: true, stage: 'review-blocked' })).toBeUndefined();
    expect(classifyRelaunchFailure({ stage: 'pr-declined' })).toBeUndefined();
    expect(classifyRelaunchFailure({ ok: false, stage: 'review-blocked' })).toBe('implementation-deficit');
  });
});

describe('칸59 배선 (A 경로: dev-cli relaunch 게이트)', () => {
  test('같은 실패 클래스가 반복되는 라운드에서 execute 재호출 없이 정지한다', async () => {
    let executions = 0;
    const executed = await executeDevSelfRun('retry-visible goal', async () => {
      executions++;
      return {
        runId: `dev-${executions}`, ok: false, stage: 'review-blocked', node: 'review', outcome: 'abandoned', prNumber: 0,
        review: { reviewed: true, verdict: 'fail', mustFix: ['- fix A'], shouldFix: [] },
        rework: { trend: 'improving', signature: '', rounds: 2 },
      } as never;
    }, { rounds: 8, printDecision: () => {} });
    // 첫 실행 + 기껏해야 한 번의 자동 재시도. 같은 클래스 연속 2회부터는 execute 를 다시 부르지 않는다.
    expect(executions).toBeLessThanOrEqual(2); // 출처: #38740 — 칸59 판정표: 첫 실행 + 자동 재시도 1회(연속 2회째부터 execute 재호출 없음)
    expect(executed).toBeDefined();
  });
});
