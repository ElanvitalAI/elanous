// RES-OPS-SCRIPTS-ABSORB (0.4.2 P1):
// Absorbed legacy `train-manager.py` lane admission & heartbeat supervision:
//   - Evaluates active lanes against policy `maxLaneConcurrency` and `heartbeatStaleMin`.
//   - Detects stale heartbeats/locks without side-door silent mutations.
//   - Records every tick/stale-lock observation with explicit actor attribution in `actor-ledger.jsonl`.
import { appendResOpsLedger } from './actor-ledger.js';
import type { ResOpsPolicies } from './registry.js';

const MIN_MS = 60_000; // not-policy: one minute in ms

export interface TrainLaneSnapshot {
  readonly laneId: string;
  readonly pr: number;
  readonly active: boolean;
  readonly lastHeartbeatMs: number;
}

export interface TrainManagerTickResult {
  readonly ok: boolean;
  readonly action: 'tick' | 'stale-lock';
  readonly activeCount: number;
  readonly capacityRemaining: number;
  readonly staleLaneIds: readonly string[];
  readonly admittedPrs: readonly number[];
}

export function runTrainManagerTick(input: {
  readonly stateRoot: string;
  readonly actor: string;
  readonly nowMs: number;
  readonly lanes: readonly TrainLaneSnapshot[];
  readonly queuedPrs: readonly number[];
  readonly policy: ResOpsPolicies['trainManager'];
  readonly dryRun?: boolean;
}): TrainManagerTickResult {
  const staleCutoffMs = input.policy.heartbeatStaleMin * MIN_MS;
  const staleLaneIds = input.lanes
    .filter((l) => l.active && input.nowMs - l.lastHeartbeatMs > staleCutoffMs)
    .map((l) => l.laneId)
    .sort();
  const healthyActive = input.lanes.filter((l) => l.active && !staleLaneIds.includes(l.laneId));
  const capacityRemaining = Math.max(0, input.policy.maxLaneConcurrency - healthyActive.length);
  const admittedPrs = staleLaneIds.length === 0 ? input.queuedPrs.slice(0, capacityRemaining) : [];
  const action: 'tick' | 'stale-lock' = staleLaneIds.length > 0 ? 'stale-lock' : 'tick';

  appendResOpsLedger(input.stateRoot, {
    at: new Date(input.nowMs).toISOString(),
    actor: input.actor,
    scriptId: 'train-manager',
    action: `train-manager.${action}`,
    target: staleLaneIds.length > 0 ? staleLaneIds.join(',') : 'train',
    status: staleLaneIds.length > 0 ? 'refused' : 'ok',
    reason:
      staleLaneIds.length > 0
        ? `stale heartbeat detected on ${staleLaneIds.join(',')} — refusing new admission`
        : `admitted=${admittedPrs.length} active=${healthyActive.length}`,
    dryRun: Boolean(input.dryRun),
    detail: { activeCount: healthyActive.length, capacityRemaining, staleLaneIds, admittedPrs },
  });

  return {
    ok: staleLaneIds.length === 0,
    action,
    activeCount: healthyActive.length,
    capacityRemaining,
    staleLaneIds,
    admittedPrs,
  };
}
