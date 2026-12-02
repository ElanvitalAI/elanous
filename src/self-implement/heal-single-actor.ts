import { randomUUID } from 'node:crypto';
import { effectiveInstanceRoot } from '../instance/resolve.js';
import {
  claimIncident,
  createFileIncidentClaimStore,
  withIncidentClaim,
  type IncidentClaim,
  type IncidentClaimStore,
  type SupervisorLoopRef,
} from '../supervision/incident-claim.js';
import { AUTOHEAL_ACTION_BY_CLASS, type AutohealAction } from './stop-autoheal.js';
import type { RunStopClass } from './run-stop.js';

export const HEAL_LOOP_REF = 'loop:heal-loop@1' as const satisfies SupervisorLoopRef;
export const RUN_SUPERVISOR_REF = 'loop:run-supervisor@1' as const satisfies SupervisorLoopRef;

export interface StopAutohealL0Prescription {
  readonly node: 'L0-prescribe';
  readonly executedBy: 'loop:heal-loop@1';
  readonly prescriptionOnly: true;
  readonly stopClass: RunStopClass;
  readonly action: AutohealAction;
}

export interface RunSupervisorAskRepairRequest {
  readonly schema: 'req/v1';
  readonly reqId: string;
  readonly kind: 'ask-repair';
  readonly from: 'loop:run-supervisor@1';
  readonly to: 'loop:heal-loop@1';
  readonly subject: { readonly kind: 'run' | 'loop'; readonly id: string };
  readonly signalRef: string;
  readonly verdict: string;
  readonly evidenceRefs: readonly string[];
  readonly prescription: StopAutohealL0Prescription;
  readonly createdAt: string;
}

export interface ExecuteHealSingleActorInput {
  readonly subjectKey: string;
  readonly incidentId: string;
  readonly stopClass: RunStopClass;
  readonly stateRoot?: string;
  readonly claimStore?: IncidentClaimStore;
  readonly now?: () => number;
  readonly leaseMs?: number;
  readonly executeRepair: (
    prescription: StopAutohealL0Prescription,
    claim: IncidentClaim,
  ) => string | Promise<string>;
}

export interface ExecuteHealSingleActorResult {
  readonly accepted: boolean;
  readonly reason?: string;
  readonly prescription?: StopAutohealL0Prescription;
  readonly claim?: IncidentClaim | null;
  readonly receipt?: string;
}

const MS_PER_MINUTE = 60_000;

/** HEAL-SINGLE-ACTOR (§4 boundary): heal-loop is the sole final actor for `run:*` and `loop:*`; `release:*` belongs to RLA. */
export function isHealLoopFinalActorSubject(subjectKey: string): boolean {
  if (subjectKey.startsWith('run:') && subjectKey.length > 'run:'.length) return true;
  if (subjectKey.startsWith('loop:') && subjectKey.length > 'loop:'.length) return true;
  return false;
}

/** Wrap stop-autoheal's static ladder as a pure L0 prescription node (computes disposition only; zero side effects). */
export function prescribeStopAutohealL0Node(stopClass: RunStopClass): StopAutohealL0Prescription {
  return {
    node: 'L0-prescribe',
    executedBy: 'loop:heal-loop@1',
    prescriptionOnly: true,
    stopClass,
    action: AUTOHEAL_ACTION_BY_CLASS[stopClass],
  };
}

/** Run-supervisor judges only and delegates execution to heal-loop via a `req/v1` `ask-repair` request. */
export function buildRunSupervisorAskRepair(input: {
  readonly reqId?: string;
  readonly subjectKind?: 'run' | 'loop';
  readonly subjectId: string;
  readonly stopClass: RunStopClass;
  readonly verdict: string;
  readonly signalRef: string;
  readonly evidenceRefs: readonly string[];
  readonly now?: Date;
}): RunSupervisorAskRepairRequest {
  if (!input.subjectId.trim()) throw new Error('ask-repair requires non-empty subjectId');
  if (!input.evidenceRefs.length) throw new Error('ask-repair requires at least one evidenceRef');
  return {
    schema: 'req/v1',
    reqId: input.reqId?.trim() || `req-heal-${randomUUID()}`,
    kind: 'ask-repair',
    from: 'loop:run-supervisor@1',
    to: 'loop:heal-loop@1',
    subject: { kind: input.subjectKind ?? 'run', id: input.subjectId.trim() },
    signalRef: input.signalRef.trim(),
    verdict: input.verdict.trim(),
    evidenceRefs: [...input.evidenceRefs],
    prescription: prescribeStopAutohealL0Node(input.stopClass),
    createdAt: (input.now ?? new Date()).toISOString(),
  };
}

/**
 * HEAL-SINGLE-ACTOR executor:
 * 1. Refuses subjects outside `run:*` / `loop:*` (such as `release:*`, owned by RLA).
 * 2. Computes the L0 stop-autoheal prescription.
 * 3. Acquires an exclusive `loop:heal-loop@1` claim and runs repair under `withIncidentClaim`.
 */
export async function executeHealSingleActor(
  input: ExecuteHealSingleActorInput,
): Promise<ExecuteHealSingleActorResult> {
  if (!isHealLoopFinalActorSubject(input.subjectKey)) {
    return {
      accepted: false,
      reason: `subject '${input.subjectKey}' is outside heal-loop 'run:*'/'loop:*' final-actor scope`,
    };
  }

  const prescription = prescribeStopAutohealL0Node(input.stopClass);
  const nowFn = input.now ?? (() => Date.now());
  const stateRoot = input.stateRoot ?? effectiveInstanceRoot();
  const store = input.claimStore ?? createFileIncidentClaimStore(stateRoot);
  const defaultLease = 30 * MS_PER_MINUTE; // 출처: SUPERVISOR-SIGNALS-AND-ACTORS-1118 §3 heal-loop claim 30분

  const claimed = await claimIncident(store, {
    incidentId: input.incidentId,
    ownerLoopRef: HEAL_LOOP_REF,
    ownerOrder: [HEAL_LOOP_REF],
    now: nowFn,
    leaseMs: input.leaseMs ?? defaultLease,
  });
  if (claimed.disposition === 'denied') {
    return { accepted: false, reason: claimed.reason, prescription, claim: claimed.claim };
  }

  const fenced = await withIncidentClaim(
    store,
    { incidentId: input.incidentId, claimToken: claimed.claim.claimToken, now: nowFn },
    () => input.executeRepair(prescription, claimed.claim),
    () => true,
  );
  if (!fenced.current) {
    return { accepted: false, reason: 'heal-loop claim fence expired', prescription, claim: claimed.claim };
  }
  return {
    accepted: true,
    prescription,
    claim: claimed.claim,
    receipt: fenced.value,
  };
}
