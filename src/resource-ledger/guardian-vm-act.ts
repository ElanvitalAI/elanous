import { appendFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import type { CloudVmAdapter, CloudVmHost, CloudVmState } from '../release-loop/cloud-vm-adapter.js';
import { debug } from '../debug/log.js';

export type GuardianPhase =
  | 'dev-normal'
  | 'land-flood'
  | 'hard-rehearsal'
  | 'gate-window'
  | 'publish'
  | 'post-publish-rail'
  | 'night-low'
  | 'incident'
  | 'unknown';

export type GuardianVmAllowedAction = 'start' | 'stop';

export interface GuardianVmDesiredTarget {
  readonly host: CloudVmHost;
  readonly desiredState: 'running' | 'stopped';
  readonly paid?: boolean;
  readonly estimatedHourlyUsd?: number;
}

export interface GuardianVmObservedHost {
  readonly host: CloudVmHost;
  readonly state: CloudVmState;
}

export interface GuardianShadowGateStatus {
  readonly matchedDays: number;
  readonly sampleCount: number;
  readonly agreementRate: number;
  readonly missedCount: number;
}

export interface GuardianVmDiff {
  readonly host: CloudVmHost;
  readonly observedState: CloudVmState;
  readonly desiredState: 'running' | 'stopped';
  readonly proposedAction: GuardianVmAllowedAction;
  readonly key: string;
}

export interface GuardianResEscalationMail {
  readonly to: 'RES';
  readonly subject: string;
  readonly host: CloudVmHost;
  readonly diffKey: string;
  readonly receiptId: string;
  readonly attempts: number;
}

export interface GuardianCostDecisionRaise {
  readonly category: 'cost';
  readonly host: CloudVmHost;
  readonly phase: GuardianPhase;
  readonly projectedHourlyUsd: number;
  readonly capHourlyUsd: number;
  readonly reason: string;
}

export interface GuardianVmConvergeReceipt {
  readonly kind: 'converge-receipt';
  readonly receiptId: string;
  readonly at: string;
  readonly phase: GuardianPhase;
  readonly freezePhase: boolean;
  readonly shadowGatePassed: boolean;
  readonly diffs: readonly GuardianVmDiff[];
  readonly actionsTaken: readonly {
    readonly host: CloudVmHost;
    readonly action: GuardianVmAllowedAction;
    readonly outcome: 'applied' | 'failed';
    readonly error?: string;
  }[];
  readonly skippedReason?: string;
  readonly resEscalations: readonly GuardianResEscalationMail[];
  readonly raisedDecisions: readonly GuardianCostDecisionRaise[];
}

export interface GuardianVmActOptions {
  readonly tickId: string;
  readonly now?: Date;
  readonly phase: GuardianPhase;
  readonly shadowGate: GuardianShadowGateStatus;
  readonly desired: readonly GuardianVmDesiredTarget[];
  readonly observed: readonly GuardianVmObservedHost[];
  readonly adapter: CloudVmAdapter;
  /** Mutable failure counter map keyed by diff key (`host:action`); 2 consecutive unconverged attempts halt & alert RES. */
  readonly unconvergedCounts?: Map<string, number>;
  readonly currentHourlyUsd?: number;
  readonly phaseHourlyCapUsd?: number;
  readonly ledgerPath?: string;
  readonly onResEscalate?: (mail: GuardianResEscalationMail) => void | Promise<void>;
  readonly onRaiseDecision?: (decision: GuardianCostDecisionRaise) => void | Promise<void>;
}

const FREEZE_PHASES: ReadonlySet<GuardianPhase> = new Set(['gate-window', 'publish', 'unknown']);
const PAID_START_BLOCKED_PHASES: ReadonlySet<GuardianPhase> = new Set(['incident', 'night-low']);

export function isVmFreezePhase(phase: GuardianPhase): boolean {
  return FREEZE_PHASES.has(phase);
}

/** GUARDIAN-PHASE-SHADOW promotion gate: 3 matched days, 30+ samples, >=95% match, 0 misses. */
export function isShadowGateSatisfied(
  gate: GuardianShadowGateStatus,
  requiredDays = 3, // 출처: GUARDIAN-RESOURCE-LEDGER-SMALLWIN-1118 §A4 (3일 일치)
  requiredSamples = 30, // 출처: GUARDIAN-RESOURCE-LEDGER-SMALLWIN-1118 §A0 (표본 30)
  requiredAgreement = 0.95, // 출처: GUARDIAN-RESOURCE-LEDGER-SMALLWIN-1118 §A0 (일치 95%+)
): boolean {
  return (
    gate.matchedDays >= requiredDays &&
    gate.sampleCount >= requiredSamples &&
    gate.agreementRate >= requiredAgreement &&
    gate.missedCount === 0
  );
}

export function computeVmDiffs(
  desired: readonly GuardianVmDesiredTarget[],
  observed: readonly GuardianVmObservedHost[],
): GuardianVmDiff[] {
  const byHost = new Map<CloudVmHost, CloudVmState>();
  for (const item of observed) byHost.set(item.host, item.state);

  const diffs: GuardianVmDiff[] = [];
  for (const target of desired) {
    const current = byHost.get(target.host) ?? 'unknown';
    if (current === 'transitioning' || current === 'unknown') continue;
    if (target.desiredState === 'running' && current === 'stopped') {
      diffs.push({
        host: target.host,
        observedState: current,
        desiredState: 'running',
        proposedAction: 'start',
        key: `${target.host}:start`,
      });
    } else if (target.desiredState === 'stopped' && current === 'running') {
      diffs.push({
        host: target.host,
        observedState: current,
        desiredState: 'stopped',
        proposedAction: 'stop',
        key: `${target.host}:stop`,
      });
    }
  }
  return diffs;
}

function appendConvergeReceipt(ledgerPath: string, receipt: GuardianVmConvergeReceipt): void {
  mkdirSync(dirname(ledgerPath), { recursive: true });
  appendFileSync(ledgerPath, `${JSON.stringify(receipt)}\n`, 'utf8');
}

/**
 * GUARDIAN-VM-ACT (S3): execute at most ONE idempotent allowlisted VM action (`start` or `stop`) per tick.
 * - Requires GUARDIAN-PHASE-SHADOW promotion gate (3-day match).
 * - Freeze phases (`gate-window`, `publish`, `unknown`) record diffs only and never act.
 * - Paid `start` exceeding hourly cost cap or in `incident`/`night-low` raises a CEO decision instead of starting.
 * - Same diff failing to converge twice halts action and escalates to RES inbox.
 */
export async function runGuardianVmActTick(
  options: GuardianVmActOptions,
  unconvergedLimit = 2, // 출처: GUARDIAN-VM-ACT 같은 diff 2회 미수렴이면 멈추고 RES 접수 우편
): Promise<GuardianVmConvergeReceipt> {
  const at = (options.now ?? new Date()).toISOString();
  const receiptId = `converge-${options.tickId}`;
  const freezePhase = isVmFreezePhase(options.phase);
  const shadowGatePassed = isShadowGateSatisfied(options.shadowGate);
  const diffs = computeVmDiffs(options.desired, options.observed);
  const counts = options.unconvergedCounts ?? new Map<string, number>();

  // Clear unconverged counters for diffs that are no longer present (converged).
  const activeDiffKeys = new Set(diffs.map((d) => d.key));
  for (const key of [...counts.keys()]) {
    if (!activeDiffKeys.has(key)) counts.delete(key);
  }

  const actionsTaken: Array<{
    readonly host: CloudVmHost;
    readonly action: GuardianVmAllowedAction;
    readonly outcome: 'applied' | 'failed';
    readonly error?: string;
  }> = [];
  const resEscalations: GuardianResEscalationMail[] = [];
  const raisedDecisions: GuardianCostDecisionRaise[] = [];
  let skippedReason: string | undefined;

  if (!shadowGatePassed) {
    skippedReason = 'shadow-gate-unmet';
  } else if (freezePhase) {
    skippedReason = `freeze-phase:${options.phase}`;
  } else if (diffs.length === 0) {
    skippedReason = 'already-converged';
  } else {
    const desiredByHost = new Map(options.desired.map((d) => [d.host, d]));
    for (const diff of diffs) {
      const priorFailures = counts.get(diff.key) ?? 0;
      if (priorFailures >= unconvergedLimit) {
        const mail: GuardianResEscalationMail = {
          to: 'RES',
          subject: `[수호자] 미수렴 vm-${diff.proposedAction} ${diff.host} ${receiptId}`,
          host: diff.host,
          diffKey: diff.key,
          receiptId,
          attempts: priorFailures,
        };
        resEscalations.push(mail);
        if (options.onResEscalate) await options.onResEscalate(mail);
        skippedReason = `halted-unconverged:${diff.key}`;
        continue;
      }

      const target = desiredByHost.get(diff.host);
      if (diff.proposedAction === 'start' && target?.paid) {
        const projected = (options.currentHourlyUsd ?? 0) + (target.estimatedHourlyUsd ?? 0);
        const overCap =
          options.phaseHourlyCapUsd !== undefined && projected > options.phaseHourlyCapUsd;
        const paidBlocked = PAID_START_BLOCKED_PHASES.has(options.phase);
        if (overCap || paidBlocked) {
          const decision: GuardianCostDecisionRaise = {
            category: 'cost',
            host: diff.host,
            phase: options.phase,
            projectedHourlyUsd: projected,
            capHourlyUsd: options.phaseHourlyCapUsd ?? 0,
            reason: paidBlocked
              ? `paid VM start blocked during ${options.phase}`
              : `projected hourly cost ${projected} exceeds cap ${options.phaseHourlyCapUsd}`,
          };
          raisedDecisions.push(decision);
          if (options.onRaiseDecision) await options.onRaiseDecision(decision);
          skippedReason = paidBlocked ? `paid-blocked:${options.phase}` : 'cost-cap-exceeded';
          continue;
        }
      }

      // Execute at most ONE allowlisted action (`start` or `stop`) per tick.
      try {
        if (diff.proposedAction === 'start') {
          await options.adapter.start(diff.host);
        } else {
          await options.adapter.stop(diff.host);
        }
        actionsTaken.push({ host: diff.host, action: diff.proposedAction, outcome: 'applied' });
        counts.set(diff.key, priorFailures + 1);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        const nextCount = priorFailures + 1;
        counts.set(diff.key, nextCount);
        actionsTaken.push({
          host: diff.host,
          action: diff.proposedAction,
          outcome: 'failed',
          error: message,
        });
        if (nextCount >= unconvergedLimit) {
          const mail: GuardianResEscalationMail = {
            to: 'RES',
            subject: `[수호자] 미수렴 vm-${diff.proposedAction} ${diff.host} ${receiptId}`,
            host: diff.host,
            diffKey: diff.key,
            receiptId,
            attempts: nextCount,
          };
          resEscalations.push(mail);
          if (options.onResEscalate) await options.onResEscalate(mail);
        }
      }
      break; // one VM action per tick
    }
  }

  const receipt: GuardianVmConvergeReceipt = {
    kind: 'converge-receipt',
    receiptId,
    at,
    phase: options.phase,
    freezePhase,
    shadowGatePassed,
    diffs,
    actionsTaken,
    ...(skippedReason ? { skippedReason } : {}),
    resEscalations,
    raisedDecisions,
  };

  if (options.ledgerPath) appendConvergeReceipt(options.ledgerPath, receipt);
  debug.log('resource.guardian', 'vm-converge-receipt', {
    receiptId,
    phase: options.phase,
    diffs: diffs.length,
    actionsTaken: actionsTaken.length,
    resEscalations: resEscalations.length,
    raisedDecisions: raisedDecisions.length,
  });

  return receipt;
}
