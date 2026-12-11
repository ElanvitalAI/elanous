// MEMBER-API-PROBE-ONE (0.4.17):
// Consolidates the 4 member API monitors (`member-api-watch`, `handle-obs`, `webchat-smoke`, `demo-smoke`)
// into a single unified probe unit & deterministic verdict kit, eliminating false REDs
// (specifically `webchat-smoke` 30-min unauthenticated 401 and transient single-sample 503 blips).

import { createHash } from 'node:crypto';

export type MemberProbeSource = 'member-api-watch' | 'handle-obs' | 'webchat-smoke' | 'demo-smoke';

export interface MemberProbeObservation {
  readonly source: MemberProbeSource;
  readonly endpoint: string;
  readonly httpStatus: number;
  readonly authenticated: boolean;
  readonly method?: 'GET' | 'POST';
  readonly retryHttpStatus?: number;
  readonly latencyMs: number;
  readonly observedAtIso: string;
}

export type ProbeCheckDisposition =
  | 'green'
  | 'expected-auth-boundary'
  | 'transient-recovered'
  | 'confirmed-red';

export interface ClassifiedProbeCheck {
  readonly source: MemberProbeSource;
  readonly endpoint: string;
  readonly httpStatus: number;
  readonly disposition: ProbeCheckDisposition;
  readonly isRed: boolean;
  readonly suppressedFalseRed: boolean;
  readonly reason: string;
}

export interface MemberApiProbeReport {
  readonly schemaVersion: 'member-api-probe-one@1';
  readonly unitCount: 1;
  readonly overall: 'green' | 'degraded' | 'red';
  readonly checks: readonly ClassifiedProbeCheck[];
  readonly coveredSources: readonly MemberProbeSource[];
  readonly missingSources: readonly MemberProbeSource[];
  readonly confirmedRedCount: number;
  readonly falseRedSuppressedCount: number;
  readonly digestSha256: string;
}

export interface ProbeWindowSummary {
  readonly totalTicks: number;
  readonly greenTicks: number;
  readonly degradedTicks: number;
  readonly trueRedTicks: number;
  readonly falseRedCount: number;
  readonly suppressedFalseRedEvents: number;
}

const ALL_SOURCES: readonly MemberProbeSource[] = [
  'member-api-watch',
  'handle-obs',
  'webchat-smoke',
  'demo-smoke',
];

export function classifyMemberProbeObservation(obs: MemberProbeObservation): ClassifiedProbeCheck {
  // 2xx / 3xx -> healthy
  if (obs.httpStatus >= 200 && obs.httpStatus < 400) {
    return {
      source: obs.source,
      endpoint: obs.endpoint,
      httpStatus: obs.httpStatus,
      disposition: 'green',
      isRed: false,
      suppressedFalseRed: false,
      reason: 'http-ok',
    };
  }

  // Authenticity check for 401:
  // An unauthenticated probe hitting a member-protected endpoint (e.g. webchat-smoke without cookie)
  // MUST receive 401 — that proves auth enforcement is healthy, NOT a RED outage.
  if (obs.httpStatus === 401 && !obs.authenticated && !(obs.source === 'member-api-watch' && obs.method === 'POST')) {
    return {
      source: obs.source,
      endpoint: obs.endpoint,
      httpStatus: obs.httpStatus,
      disposition: 'expected-auth-boundary',
      isRed: false,
      suppressedFalseRed: true,
      reason: 'unauthenticated-probe-401-expected',
    };
  }

  // Authenticity check for transient 503 (e.g. rolling deploy / brief relay reconnect):
  // If immediate confirmation retry succeeds (2xx/3xx), classify as transient-recovered (not false RED).
  if (
    obs.httpStatus === 503 &&
    obs.retryHttpStatus !== undefined &&
    obs.retryHttpStatus >= 200 &&
    obs.retryHttpStatus < 400
  ) {
    return {
      source: obs.source,
      endpoint: obs.endpoint,
      httpStatus: obs.httpStatus,
      disposition: 'transient-recovered',
      isRed: false,
      suppressedFalseRed: true,
      reason: `transient-503-recovered-on-retry:${obs.retryHttpStatus}`,
    };
  }

  // Persistent 503, authenticated 401 (broken session/token validation), or any other 4xx/5xx -> confirmed RED
  const reason =
    obs.httpStatus === 401 && obs.authenticated
      ? 'authenticated-session-rejected-401'
      : obs.httpStatus === 503
        ? `persistent-503:retry=${obs.retryHttpStatus ?? 'none'}`
        : `http-failure:${obs.httpStatus}`;

  return {
    source: obs.source,
    endpoint: obs.endpoint,
    httpStatus: obs.httpStatus,
    disposition: 'confirmed-red',
    isRed: true,
    suppressedFalseRed: false,
    reason,
  };
}

export function evaluateUnifiedMemberApiProbe(
  observations: readonly MemberProbeObservation[],
): MemberApiProbeReport {
  const checks = observations.map(classifyMemberProbeObservation);
  const coveredSet = new Set<MemberProbeSource>(observations.map((o) => o.source));
  const coveredSources = ALL_SOURCES.filter((s) => coveredSet.has(s));
  const missingSources = ALL_SOURCES.filter((s) => !coveredSet.has(s));

  const confirmedRedCount = checks.filter((c) => c.isRed).length;
  const falseRedSuppressedCount = checks.filter((c) => c.suppressedFalseRed).length;
  const hasDegraded = checks.some((c) => c.disposition === 'transient-recovered') || missingSources.length > 0;

  const overall: MemberApiProbeReport['overall'] =
    confirmedRedCount > 0 ? 'red' : hasDegraded ? 'degraded' : 'green';

  const payload = {
    schemaVersion: 'member-api-probe-one@1' as const,
    unitCount: 1 as const,
    overall,
    checks,
    coveredSources,
    missingSources,
    confirmedRedCount,
    falseRedSuppressedCount,
  };
  const digestSha256 = createHash('sha256').update(JSON.stringify(payload)).digest('hex');

  return { ...payload, digestSha256 };
}

export function evaluateProbeWindow(
  ticks: ReadonlyArray<{
    readonly observations: readonly MemberProbeObservation[];
    readonly expectedTrueOutage: boolean;
  }>,
): ProbeWindowSummary {
  let greenTicks = 0;
  let degradedTicks = 0;
  let trueRedTicks = 0;
  let falseRedCount = 0;
  let suppressedFalseRedEvents = 0;

  for (const tick of ticks) {
    const report = evaluateUnifiedMemberApiProbe(tick.observations);
    suppressedFalseRedEvents += report.falseRedSuppressedCount;
    if (report.overall === 'red') {
      if (tick.expectedTrueOutage) {
        trueRedTicks++;
      } else {
        falseRedCount++;
      }
    } else if (report.overall === 'degraded') {
      degradedTicks++;
    } else {
      greenTicks++;
    }
  }

  return {
    totalTicks: ticks.length,
    greenTicks,
    degradedTicks,
    trueRedTicks,
    falseRedCount,
    suppressedFalseRedEvents,
  };
}
