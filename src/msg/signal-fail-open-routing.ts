import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';

export type SignalWakeOutcome = 'delivered' | 'queued' | 'unknown' | 'failed';

export type SignalFailOpenAction =
  | 'normal_dispatch'
  | 'top_priority_check'
  | 'retry_and_alert';

export type SignalFailOpenReason =
  | 'known_signal'
  | 'unknown_source'
  | 'unknown_agent_status'
  | 'unknown_wake_outcome';

export interface SignalFailOpenRoutingPolicy {
  schema: number;
  knownSources: string[];
  knownAgentStatuses: string[];
  unknownRouteBucket: string;
  unknownWakeRetryCount: number;
  unknownWakeAlertEnabled: boolean;
  allowSilentDropOnUnknown: boolean;
}

export interface IncomingSignalEvent {
  id: string;
  source?: string | null;
  agentStatus?: string | null;
  wakeResult?: SignalWakeOutcome | string | null;
  priority?: string | null;
  summary?: string;
}

export interface SignalRouteDecision {
  id: string;
  action: SignalFailOpenAction;
  routeBucket: string;
  routeBucketKo: string;
  dropped: false;
  retryCount: number;
  emitAlert: boolean;
  reasons: SignalFailOpenReason[];
}

export interface SignalBatchRouteReport {
  total: number;
  droppedCount: number;
  normalCount: number;
  topPriorityCount: number;
  retryAndAlertCount: number;
  decisions: SignalRouteDecision[];
  orderedIds: string[];
  canonicalDigest: string;
}

export interface AllowlistFilterDescriptor {
  filterName: string;
  allowedValues: readonly string[];
  onUnmatched: 'drop' | 'ignore' | 'route_top_priority' | 'retry_and_alert';
}

export interface AllowlistAuditResult {
  ok: boolean;
  violations: Array<{
    filterName: string;
    onUnmatched: string;
    reason: 'allowlist_silent_drop_forbidden';
  }>;
}

const DEFAULT_POLICY_PATH = resolve(
  import.meta.dir,
  '../../graphs/policies/signal-fail-open-routing.yaml',
);

export function loadSignalFailOpenRoutingPolicy(
  policyPath = DEFAULT_POLICY_PATH,
): SignalFailOpenRoutingPolicy {
  const raw = readFileSync(policyPath, 'utf8');
  const parsed = parseYaml(raw) as Partial<SignalFailOpenRoutingPolicy> | null;
  if (!parsed || typeof parsed !== 'object') {
    throw new Error(`Invalid signal-fail-open-routing policy at ${policyPath}`);
  }
  if (
    typeof parsed.schema !== 'number' ||
    !Array.isArray(parsed.knownSources) ||
    !Array.isArray(parsed.knownAgentStatuses) ||
    typeof parsed.unknownRouteBucket !== 'string' ||
    !parsed.unknownRouteBucket.trim() ||
    typeof parsed.unknownWakeRetryCount !== 'number' ||
    typeof parsed.unknownWakeAlertEnabled !== 'boolean' ||
    typeof parsed.allowSilentDropOnUnknown !== 'boolean'
  ) {
    throw new Error(`Malformed signal-fail-open-routing policy at ${policyPath}`);
  }
  if (parsed.allowSilentDropOnUnknown !== false) {
    throw new Error('signal-fail-open-routing policy invariant violated: allowSilentDropOnUnknown must be false');
  }
  return {
    schema: parsed.schema,
    knownSources: parsed.knownSources.map((s) => String(s).trim().toLowerCase()),
    knownAgentStatuses: parsed.knownAgentStatuses.map((s) => String(s).trim().toLowerCase()),
    unknownRouteBucket: parsed.unknownRouteBucket.trim(),
    unknownWakeRetryCount: parsed.unknownWakeRetryCount,
    unknownWakeAlertEnabled: parsed.unknownWakeAlertEnabled,
    allowSilentDropOnUnknown: parsed.allowSilentDropOnUnknown,
  };
}

/**
 * Fail-open signal router: never drops unknown sources, unknown agent statuses (e.g. `agent_status=unknown`),
 * or unknown wake results. Routes unknown source/status to `top_priority_check` (최우선 확인),
 * and unknown/failed wake outcomes to `retry_and_alert` (재시도+경보).
 */
export function routeSignalFailOpen(
  signal: IncomingSignalEvent,
  options?: { policy?: SignalFailOpenRoutingPolicy },
): SignalRouteDecision {
  const policy = options?.policy ?? loadSignalFailOpenRoutingPolicy();
  const knownSourceSet = new Set(policy.knownSources);
  const knownStatusSet = new Set(policy.knownAgentStatuses);

  const reasons: SignalFailOpenReason[] = [];

  const src = signal.source?.trim().toLowerCase() ?? '';
  if (!src || !knownSourceSet.has(src)) {
    reasons.push('unknown_source');
  }

  const status = signal.agentStatus?.trim().toLowerCase() ?? '';
  if (signal.agentStatus !== undefined && (!status || status === 'unknown' || !knownStatusSet.has(status))) {
    reasons.push('unknown_agent_status');
  }

  const wake = signal.wakeResult?.trim().toLowerCase() ?? '';
  const wakeUnknownOrFailed = wake === 'unknown' || wake === 'failed';
  if (wakeUnknownOrFailed) {
    reasons.push('unknown_wake_outcome');
  }

  if (wakeUnknownOrFailed) {
    return {
      id: signal.id,
      action: 'retry_and_alert',
      routeBucket: policy.unknownRouteBucket,
      routeBucketKo: '최우선 확인(재시도+경보)',
      dropped: false,
      retryCount: policy.unknownWakeRetryCount,
      emitAlert: policy.unknownWakeAlertEnabled,
      reasons,
    };
  }

  if (reasons.length > 0) {
    return {
      id: signal.id,
      action: 'top_priority_check',
      routeBucket: policy.unknownRouteBucket,
      routeBucketKo: '최우선 확인',
      dropped: false,
      retryCount: 0,
      emitAlert: false,
      reasons,
    };
  }

  return {
    id: signal.id,
    action: 'normal_dispatch',
    routeBucket: 'standard',
    routeBucketKo: '일반 처리',
    dropped: false,
    retryCount: 0,
    emitAlert: false,
    reasons: ['known_signal'],
  };
}

function actionRank(action: SignalFailOpenAction): number {
  switch (action) {
    case 'retry_and_alert':
      return 0;
    case 'top_priority_check':
      return 1;
    case 'normal_dispatch':
      return 2;
  }
}

export function routeSignalsBatchFailOpen(
  signals: readonly IncomingSignalEvent[],
  options?: { policy?: SignalFailOpenRoutingPolicy },
): SignalBatchRouteReport {
  const policy = options?.policy ?? loadSignalFailOpenRoutingPolicy();
  const decisions = signals.map((sig) => routeSignalFailOpen(sig, { policy }));

  let normalCount = 0;
  let topPriorityCount = 0;
  let retryAndAlertCount = 0;
  for (const d of decisions) {
    if (d.action === 'normal_dispatch') normalCount += 1;
    else if (d.action === 'top_priority_check') topPriorityCount += 1;
    else retryAndAlertCount += 1;
  }

  const orderedIds = [...decisions]
    .sort((a, b) => actionRank(a.action) - actionRank(b.action) || a.id.localeCompare(b.id))
    .map((d) => d.id);

  const canonicalDigest = createHash('sha256')
    .update(JSON.stringify({ orderedIds, decisions }))
    .digest('hex');

  return {
    total: signals.length,
    droppedCount: 0,
    normalCount,
    topPriorityCount,
    retryAndAlertCount,
    decisions,
    orderedIds,
    canonicalDigest,
  };
}

/** Static ratchet checker ensuring no monitoring allowlist filter silently drops/ignores unmatched signals. */
export function auditAllowlistFiltersNoSilentDrop(
  filters: readonly AllowlistFilterDescriptor[],
): AllowlistAuditResult {
  const violations: AllowlistAuditResult['violations'] = [];
  for (const f of filters) {
    if (f.onUnmatched === 'drop' || f.onUnmatched === 'ignore') {
      violations.push({
        filterName: f.filterName,
        onUnmatched: f.onUnmatched,
        reason: 'allowlist_silent_drop_forbidden',
      });
    }
  }
  return {
    ok: violations.length === 0,
    violations,
  };
}
