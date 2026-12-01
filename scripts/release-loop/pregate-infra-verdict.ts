import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';

export type StructuredScenarioOutcomeKind =
  | 'pass'
  | 'fail'
  | 'regression'
  | 'assertion-failed'
  | 'timeout'
  | 'sandbox-failed'
  | 'infra-error'
  | 'unmeasured';

export type PregateFocusedVerdictCode =
  | 'PREGATE_FOCUSED_PASS'
  | 'UNMEASURED_HOST_DEFECT'
  | 'FOCUSED_NEW_FAILURE';

export interface PregateInfraVerdictPolicy {
  schema: number;
  infraOutcomeKinds: StructuredScenarioOutcomeKind[];
  regressionOutcomeKinds: StructuredScenarioOutcomeKind[];
  simRequiredCapabilities: string[];
  infraVerdictCode: PregateFocusedVerdictCode;
  regressionVerdictCode: PregateFocusedVerdictCode;
  passVerdictCode: PregateFocusedVerdictCode;
  mixedFailureTakesPrecedence: boolean;
}

export interface PregateScenarioOutcome {
  scenarioId: string;
  hostId: string;
  outcome: StructuredScenarioOutcomeKind;
  hostDefectCode?: string | null;
}

export interface PregateFocusedVerdictReport {
  verdict: PregateFocusedVerdictCode;
  verdictKo: string;
  isRegression: boolean;
  unmeasuredHostDefect: boolean;
  totalScenarios: number;
  passedIds: string[];
  regressionIds: string[];
  infraDefectIds: string[];
  affectedHosts: string[];
  canonicalDigest: string;
}

export interface PregateHostCapability {
  hostId: string;
  capabilities: readonly string[];
  healthy: boolean;
}

export interface ExcludedSimHost {
  hostId: string;
  reason: 'unhealthy' | 'missing_capability';
  missingCapabilities: string[];
}

export interface SimHostSelectionResult {
  eligibleHosts: string[];
  excludedHosts: ExcludedSimHost[];
}

export interface SimAssignmentItem {
  scenarioId: string;
  hostId: string;
}

export interface SimAssignmentResult {
  ok: boolean;
  reasonCode: 'assigned' | 'no_capable_sim_host';
  assignments: SimAssignmentItem[];
  excludedHosts: ExcludedSimHost[];
}

const DEFAULT_POLICY_PATH = resolve(
  import.meta.dir,
  '../../graphs/policies/pregate-infra-error-not-regression.yaml',
);

export function loadPregateInfraVerdictPolicy(
  policyPath = DEFAULT_POLICY_PATH,
): PregateInfraVerdictPolicy {
  const raw = readFileSync(policyPath, 'utf8');
  const parsed = parseYaml(raw) as Partial<PregateInfraVerdictPolicy> | null;
  if (!parsed || typeof parsed !== 'object') {
    throw new Error(`Invalid pregate-infra-error-not-regression policy at ${policyPath}`);
  }
  if (
    typeof parsed.schema !== 'number' ||
    !Array.isArray(parsed.infraOutcomeKinds) ||
    !Array.isArray(parsed.regressionOutcomeKinds) ||
    !Array.isArray(parsed.simRequiredCapabilities) ||
    typeof parsed.infraVerdictCode !== 'string' ||
    typeof parsed.regressionVerdictCode !== 'string' ||
    typeof parsed.passVerdictCode !== 'string' ||
    typeof parsed.mixedFailureTakesPrecedence !== 'boolean'
  ) {
    throw new Error(`Malformed pregate-infra-error-not-regression policy at ${policyPath}`);
  }
  return parsed as PregateInfraVerdictPolicy;
}

/**
 * Classifies focused pregate scenario outcomes purely from structured `outcome` fields (zero string matching).
 * `sandbox-failed` / `infra-error` / `unmeasured` produce `UNMEASURED_HOST_DEFECT`, never `FOCUSED_NEW_FAILURE`.
 */
export function classifyPregateFocusedVerdict(
  outcomes: readonly PregateScenarioOutcome[],
  options?: { policy?: PregateInfraVerdictPolicy },
): PregateFocusedVerdictReport {
  const policy = options?.policy ?? loadPregateInfraVerdictPolicy();
  const infraSet = new Set<StructuredScenarioOutcomeKind>(policy.infraOutcomeKinds);
  const regressionSet = new Set<StructuredScenarioOutcomeKind>(policy.regressionOutcomeKinds);

  const passedIds: string[] = [];
  const regressionIds: string[] = [];
  const infraDefectIds: string[] = [];
  const affectedHostSet = new Set<string>();

  for (const row of outcomes) {
    if (row.outcome === 'pass') {
      passedIds.push(row.scenarioId);
    } else if (infraSet.has(row.outcome)) {
      infraDefectIds.push(row.scenarioId);
      affectedHostSet.add(row.hostId);
    } else if (regressionSet.has(row.outcome)) {
      regressionIds.push(row.scenarioId);
    } else {
      // Unknown structured outcome fails closed as unmeasured host defect rather than silently passing.
      infraDefectIds.push(row.scenarioId);
      affectedHostSet.add(row.hostId);
    }
  }

  passedIds.sort((a, b) => a.localeCompare(b));
  regressionIds.sort((a, b) => a.localeCompare(b));
  infraDefectIds.sort((a, b) => a.localeCompare(b));
  const affectedHosts = [...affectedHostSet].sort((a, b) => a.localeCompare(b));

  let verdict: PregateFocusedVerdictCode;
  let verdictKo: string;
  let isRegression = false;
  const unmeasuredHostDefect = infraDefectIds.length > 0;

  if (regressionIds.length > 0 && (policy.mixedFailureTakesPrecedence || !unmeasuredHostDefect)) {
    verdict = policy.regressionVerdictCode;
    verdictKo = '집중 시험 회귀 실패';
    isRegression = true;
  } else if (unmeasuredHostDefect) {
    verdict = policy.infraVerdictCode;
    verdictKo = '미측정·호스트 결함';
    isRegression = false;
  } else {
    verdict = policy.passVerdictCode;
    verdictKo = '집중 시험 통과';
    isRegression = false;
  }

  const canonicalDigest = createHash('sha256')
    .update(
      JSON.stringify({
        verdict,
        passedIds,
        regressionIds,
        infraDefectIds,
        affectedHosts,
      }),
    )
    .digest('hex');

  return {
    verdict,
    verdictKo,
    isRegression,
    unmeasuredHostDefect,
    totalScenarios: outcomes.length,
    passedIds,
    regressionIds,
    infraDefectIds,
    affectedHosts,
    canonicalDigest,
  };
}

/**
 * Selects only healthy hosts satisfying every required sim capability (default: `network-isolation`).
 * Hosts lacking required capabilities receive 0 sim assignments.
 */
export function selectSimEligibleHosts(
  hosts: readonly PregateHostCapability[],
  options?: {
    requiredCapabilities?: readonly string[];
    policy?: PregateInfraVerdictPolicy;
  },
): SimHostSelectionResult {
  const policy = options?.policy ?? loadPregateInfraVerdictPolicy();
  const required = [...new Set(options?.requiredCapabilities ?? policy.simRequiredCapabilities)].sort(
    (a, b) => a.localeCompare(b),
  );

  const eligibleHosts: string[] = [];
  const excludedHosts: ExcludedSimHost[] = [];

  const sorted = [...hosts].sort((a, b) => a.hostId.localeCompare(b.hostId));
  for (const host of sorted) {
    if (!host.healthy) {
      excludedHosts.push({
        hostId: host.hostId,
        reason: 'unhealthy',
        missingCapabilities: [],
      });
      continue;
    }
    const caps = new Set(host.capabilities);
    const missing = required.filter((cap) => !caps.has(cap));
    if (missing.length > 0) {
      excludedHosts.push({
        hostId: host.hostId,
        reason: 'missing_capability',
        missingCapabilities: missing,
      });
      continue;
    }
    eligibleHosts.push(host.hostId);
  }

  return { eligibleHosts, excludedHosts };
}

export function assignSimScenariosToHosts(
  scenarioIds: readonly string[],
  hosts: readonly PregateHostCapability[],
  options?: {
    requiredCapabilities?: readonly string[];
    policy?: PregateInfraVerdictPolicy;
  },
): SimAssignmentResult {
  const { eligibleHosts, excludedHosts } = selectSimEligibleHosts(hosts, options);
  if (eligibleHosts.length === 0) {
    return {
      ok: false,
      reasonCode: 'no_capable_sim_host',
      assignments: [],
      excludedHosts,
    };
  }
  const sortedScenarios = [...scenarioIds].sort((a, b) => a.localeCompare(b));
  const assignments: SimAssignmentItem[] = sortedScenarios.map((scenarioId, index) => ({
    scenarioId,
    hostId: eligibleHosts[index % eligibleHosts.length]!,
  }));
  return {
    ok: true,
    reasonCode: 'assigned',
    assignments,
    excludedHosts,
  };
}
