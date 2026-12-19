/**
 * ⭐ `OBS-T96` 🅐 — 정합 «뒤» 게이트 관측 payload.
 *
 * 🔑 실패일 때만 두 칸을 더한다 — 성공 경로 payload 를 바꾸면 기존 소비자가 흔들린다.
 *   `moduleLoadFailure` 는 ***「산출이 상했다」와 「그 순간 트리가 불일치했다」***를 가르는 값이다.
 */
export type PostSyncStatus = 'merged' | 'llm-resolved' | 'deterministic-resolved';

type PostSyncGatePolicy = {
  exempted: boolean;
  exemptionWithheld: boolean;
  mustStop: boolean;
};

/** 타임아웃 또는 재실행 강등«뿐»인 게이트 실패 — 도입 0 · 미분류 0 · (timedOut + flakyRerun) > 0 · 자식 책임 없음. */
export const GATE_TIMEOUT_UNMEASURED_MERGE_REASON = 'gate-timeout-unmeasured';

export function isTimeoutOnlyUnmeasuredGate(facts: {
  introduced?: number;
  unknown?: number;
  timedOut?: number;
  flakyRerun?: number;
  childResponsibility?: string;
} | undefined): facts is {
  introduced: 0;
  unknown: 0;
  timedOut: number;
  childResponsibility: 'none';
} {
  return facts?.introduced === 0
    && facts.unknown === 0
    && ((facts.timedOut ?? 0) + (facts.flakyRerun ?? 0)) > 0
    && facts.childResponsibility === 'none';
}

export function decideGateFailureDisposition(facts: {
  introduced: number;
  preexisting: number;
  unknown: number;
  unknownReason?: string;
  childResponsibility?: string;
} | undefined): 'escalate-child-unrelated' | 'rework-facts-unmeasured' | 'rework' {
  if (facts?.childResponsibility !== 'none') return 'rework';
  if (facts.unknownReason !== undefined || facts.unknown > 0 || facts.preexisting > 0) return 'escalate-child-unrelated';
  if (facts.introduced === 0 && facts.preexisting === 0 && facts.unknown === 0) return 'rework-facts-unmeasured';
  return 'rework';
}

export function postSyncTimeoutOnly(facts: { introduced?: number; unknown?: number; timedOut?: number; flakyRerun?: number; childResponsibility?: string } | undefined): boolean {
  // Post-sync attribution may omit childResponsibility; zero introduced/unknown with only
  // timeout evidence is sufficient here, without weakening the main-loop predicate.
  return (facts?.childResponsibility === undefined || facts.childResponsibility === 'none')
    && isTimeoutOnlyUnmeasuredGate(facts && { ...facts, childResponsibility: 'none' });
}

export function postSyncGatePolicy(
  passed: boolean,
  facts: { introduced?: number; unknown?: number; timedOut?: number; flakyRerun?: number; childResponsibility?: string } | undefined,
  syncStatus: PostSyncStatus,
): PostSyncGatePolicy {
  const timeoutOnly = !passed && postSyncTimeoutOnly(facts);
  const introduced = (facts?.introduced ?? 0) > 0;
  const childResponsibility = facts?.childResponsibility;
  const exemptionWithheld = !timeoutOnly && !passed
    && !introduced && childResponsibility === 'none'
    && syncStatus === 'llm-resolved';
  const exempted = !passed
    && (timeoutOnly || (!introduced && childResponsibility === 'none' && (syncStatus === 'merged' || syncStatus === 'deterministic-resolved')));
  return {
    exempted,
    exemptionWithheld,
    mustStop: !passed && !timeoutOnly && (introduced || childResponsibility !== 'none' || exemptionWithheld),
  };
}

export function postSyncGateObservation(
  regate: {
    passed: boolean;
    deferredToLand?: true;
    log?: string;
    scopeReason?: string;
    testStepExecuted?: boolean;
    measuredFileCount?: number;
    comparisonBase?: string | null;
    reflectGateFacts?: { introduced: number; preexisting: number; unknown: number; timedOut?: number; flakyRerun?: number; childResponsibility?: string };
  },
  branch: string,
  detectModuleLoadFailure: (output: string) => boolean,
  syncStatus: PostSyncStatus,
): Record<string, unknown> {
  if (regate.deferredToLand) return {
    passed: false,
    deferredToLand: true,
    gateExecuted: false,
    mode: 'deferred-to-land',
    branch,
    syncStatus,
    landingGate: 'merge-train',
  };
  const facts = regate.reflectGateFacts;
  const { exempted, exemptionWithheld } = postSyncGatePolicy(
    regate.passed,
    facts,
    syncStatus,
  );
  return {
    passed: regate.passed,
    mode: 'full',
    branch,
    syncStatus,
    scopeReason: regate.scopeReason ?? 'unavailable',
    measuredFileCount: regate.measuredFileCount ?? 0,
    comparisonBase: regate.comparisonBase ?? null,
    childResponsibility: facts?.childResponsibility ?? null,
    exempted,
    exemptionWithheld,
    ...(regate.passed ? {} : {
      moduleLoadFailure: detectModuleLoadFailure(regate.log ?? ''),
      testStepExecuted: regate.testStepExecuted ?? null,
      ...(facts ? {
        introduced: facts.introduced,
        preexisting: facts.preexisting,
        unknown: facts.unknown,
        timedOut: facts.timedOut ?? 0,
      } : {}),
    }),
  };
}
