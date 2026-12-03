// 칸59 TA-RETRY-VISIBLE-NO-AUTO — 자동 재발사(retry)의 허용/정지를 한 곳에서 판정한다.
// 규칙: 첫 재시도는 허용하고 attempt 를 기록한다. 같은 실패 클래스가 연속으로 관측되면
// (기본 2회) 더 이상 자동 재발사하지 않고 사람 판단을 기다린다(halt-for-human).
// 절대 상한(maxAttempts)은 클래스와 무관하게 항상 적용된다.

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';

/** 실패 클래스 키 — 정규값: 'credential-failure' | 'provider-error' | 'implementation-deficit'. 호출자의 분류 키를 그대로 받는다. */
export type RetryFailureClass = string;

export interface DecideRetryInput {
  /** 직전 실패의 분류 키. 없으면 첫 재시도로 본다. */
  lastFailureClass?: RetryFailureClass;
  /** 같은 클래스가 연속으로 관측된 횟수 (클래스가 바뀌면 호출자가 1로 되돌린다). */
  consecutiveSameClass: number;
  /** 같은 클래스 연속 허용 한도. */
  maxConsecutiveSameClass?: number;
  /** 지금까지 실행된 시도 수. */
  attempt: number;
  /** 절대 상한. */
  maxAttempts: number;
}

export interface RetryDecision {
  action: 'allow' | 'halt-for-human';
  /** 허용 시 다음 시도 번호, 정지 시 마지막 시도 번호. */
  attempt: number;
  reason: string;
}

export function loadRetryAttemptPolicy(path = resolve(import.meta.dir, '../../graphs/policies/retry-attempt.yaml')): { maxConsecutiveSameClass: number; maxRetryAttempts: number } {
  const raw: unknown = parseYaml(readFileSync(path, 'utf8'));
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('invalid retry attempt policy');
  const policy = raw as Record<string, unknown>;
  const maxConsecutiveSameClass = policy.max_consecutive_same_class;
  const maxRetryAttempts = policy.max_retry_attempts;
  if (typeof maxConsecutiveSameClass !== 'number' || !Number.isInteger(maxConsecutiveSameClass) || maxConsecutiveSameClass < 1 ||
      typeof maxRetryAttempts !== 'number' || !Number.isInteger(maxRetryAttempts) || maxRetryAttempts < 1) {
    throw new Error('invalid retry attempt policy limits');
  }
  return { maxConsecutiveSameClass, maxRetryAttempts };
}

const retryPolicy = loadRetryAttemptPolicy();
export const DEFAULT_MAX_CONSECUTIVE_SAME_CLASS = retryPolicy.maxConsecutiveSameClass;
export const DEFAULT_MAX_RETRY_ATTEMPTS = retryPolicy.maxRetryAttempts;

export const decideRetry = ({
  lastFailureClass,
  consecutiveSameClass,
  maxConsecutiveSameClass = DEFAULT_MAX_CONSECUTIVE_SAME_CLASS,
  attempt,
  maxAttempts,
}: DecideRetryInput): RetryDecision => {
  const next = attempt + 1;
  if (next > maxAttempts) {
    return { action: 'halt-for-human', attempt, reason: `max-attempts:${attempt}/${maxAttempts}` };
  }
  if (lastFailureClass !== undefined && consecutiveSameClass >= maxConsecutiveSameClass) {
    return { action: 'halt-for-human', attempt: next, reason: `same-class:${lastFailureClass}x${consecutiveSameClass}` };
  }
  return {
    action: 'allow',
    attempt: next,
    reason: lastFailureClass === undefined ? 'first-retry' : `class:${lastFailureClass}x${consecutiveSameClass}`,
  };
};

/** 개발면(dev) 재발사용 경량 분류 — 성공 라운드(ok:true 또는 성공 stage)는 재발사 정책 대상이
 *  아니므로 undefined 를 반환해 라운드 재실행을 막지 않는다. 실패 계열만 클래스 키로 나눈다. */
export const classifyRelaunchFailure = (failed: { stage?: string; ok?: boolean }): RetryFailureClass | undefined => {
  if (failed.ok === true) return undefined;
  const stage = failed.stage ?? '';
  if (failed.ok !== false && (stage === '' || stage === 'merged' || stage === 'pr-declined' || stage === 'converged')) return undefined;
  if (stage.includes('credential')) return 'credential-failure';
  if (stage.includes('provider') || stage.includes('gateway') || stage.includes('network')) return 'provider-error';
  return 'implementation-deficit';
};
