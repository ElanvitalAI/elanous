import { appendFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { debug } from '../debug/log.js';
import { effectiveInstanceRoot } from '../instance/resolve.js';
import {
  claimIncident,
  createFileIncidentClaimStore,
  withIncidentClaim,
  type IncidentClaim,
  type IncidentClaimStore,
  type SupervisorLoopRef,
} from '../supervision/incident-claim.js';
import {
  gateAutohealAsRlaRecipe,
  type GateAutohealInput,
  type GateAutohealRlaRecipeResult,
} from '../../scripts/release-loop/gate-autoheal.js';

export const RLA_LOOP_REF = 'loop:rla@1' as const satisfies SupervisorLoopRef;
export const RLA_WIRED_SIGNALS = ['gate.failed', 'release.incident', 'run.failed'] as const;
export type RlaWiredSignalType = (typeof RLA_WIRED_SIGNALS)[number];

export interface RlaSignalRecord {
  readonly schema: 'sig/v1';
  readonly type: RlaWiredSignalType;
  readonly subject: { readonly kind: 'release'; readonly id: string };
  readonly severity: 'info' | 'warn' | 'red';
  readonly evidenceRef: string;
  readonly signature: string;
  readonly dedupeKey: string;
  readonly source: SupervisorLoopRef;
  readonly finalActor: SupervisorLoopRef;
  readonly at: string;
}

/** RLA is the sole final actor for `release:*` subjects; `run:*` and `loop:*` belong to heal-loop. */
export function isRlaFinalActorSubject(subjectKey: string): boolean {
  return subjectKey.startsWith('release:') && subjectKey.length > 'release:'.length;
}

/** Emit one of the three RLA-wired signals (`gate.failed`, `release.incident`, `run.failed`) into `signal.<type>` and the supervision ledger. */
export function emitRlaSignal(
  input: {
    readonly type: RlaWiredSignalType;
    readonly releaseId: string;
    readonly severity: 'info' | 'warn' | 'red';
    readonly evidenceRef: string;
    readonly signature?: string;
    readonly at?: string;
  },
  opts: { readonly stateRoot?: string } = {},
): RlaSignalRecord {
  if (!input.releaseId.trim()) {
    throw new Error('emitRlaSignal requires non-empty releaseId');
  }
  const at = input.at ?? new Date().toISOString();
  const signature = input.signature?.trim() || 'default';
  const releaseId = input.releaseId.trim();
  const record: RlaSignalRecord = {
    schema: 'sig/v1',
    type: input.type,
    subject: { kind: 'release', id: releaseId },
    severity: input.severity,
    evidenceRef: input.evidenceRef.trim() || `release:${releaseId}`,
    signature,
    dedupeKey: `${input.type}:${releaseId}:${signature}`,
    source: RLA_LOOP_REF,
    finalActor: RLA_LOOP_REF,
    at,
  };

  const stateRoot = opts.stateRoot ?? effectiveInstanceRoot();
  const ledgerPath = join(stateRoot, 'supervision', 'signals', `${at.slice(0, 10)}.jsonl`);
  mkdirSync(dirname(ledgerPath), { recursive: true });
  appendFileSync(ledgerPath, `${JSON.stringify(record)}\n`, 'utf8');
  debug.log(`signal.${record.type}`, 'emitted', record, {
    level: record.severity === 'red' ? 'error' : record.severity === 'warn' ? 'warn' : 'info',
  });
  return record;
}

export interface DispatchRlaGateAutohealInput {
  readonly subjectKey: string;
  readonly incidentId: string;
  readonly autoheal: GateAutohealInput;
  readonly evidenceRef: string;
  readonly stateRoot?: string;
  readonly claimStore?: IncidentClaimStore;
  readonly now?: () => number;
  readonly leaseMs?: number;
  readonly executePrescription: (
    recipe: GateAutohealRlaRecipeResult,
    claim: IncidentClaim,
  ) => void | Promise<void>;
}

export interface DispatchRlaGateAutohealResult {
  readonly accepted: boolean;
  readonly reason?: string;
  readonly signal?: RlaSignalRecord;
  readonly recipe?: GateAutohealRlaRecipeResult;
  readonly claim?: IncidentClaim | null;
}

const MS_PER_MINUTE = 60_000;

/**
 * RLA-SIGNAL-WIRE end-to-end flow:
 * 1. Enforce `release:*` sole-actor boundary (refuse non-`release:*` subjects so heal-loop keeps `run:*`/`loop:*`).
 * 2. Emit `gate.failed` signal into the supervision ledger + `signal.gate.failed` log category.
 * 3. Compute recovery prescription via `gateAutohealAsRlaRecipe` (pure recipe — zero side effects).
 * 4. Claim the incident for `loop:rla@1` and execute the prescription under `withIncidentClaim`.
 */
export async function dispatchRlaGateAutoheal(
  input: DispatchRlaGateAutohealInput,
): Promise<DispatchRlaGateAutohealResult> {
  if (!isRlaFinalActorSubject(input.subjectKey)) {
    return {
      accepted: false,
      reason: `subject '${input.subjectKey}' is outside RLA 'release:*' final-actor scope`,
    };
  }

  const releaseId = input.subjectKey.slice('release:'.length);
  const nowFn = input.now ?? (() => Date.now());
  const stateRoot = input.stateRoot ?? effectiveInstanceRoot();
  const signal = emitRlaSignal(
    {
      type: 'gate.failed',
      releaseId,
      severity: 'red',
      evidenceRef: input.evidenceRef,
      signature: input.autoheal.signature,
      at: new Date(nowFn()).toISOString(),
    },
    { stateRoot },
  );

  const recipe = gateAutohealAsRlaRecipe(input.autoheal);
  const store = input.claimStore ?? createFileIncidentClaimStore(stateRoot);
  const defaultLease = 30 * MS_PER_MINUTE; // 출처: SUPERVISOR-SIGNALS-AND-ACTORS-1118 §3 RLA claim 30분
  const claimed = await claimIncident(store, {
    incidentId: input.incidentId,
    ownerLoopRef: RLA_LOOP_REF,
    ownerOrder: [RLA_LOOP_REF],
    now: nowFn,
    leaseMs: input.leaseMs ?? defaultLease,
  });
  if (claimed.disposition === 'denied') {
    return { accepted: false, reason: claimed.reason, signal, recipe, claim: claimed.claim };
  }

  const fenced = await withIncidentClaim(
    store,
    { incidentId: input.incidentId, claimToken: claimed.claim.claimToken, now: nowFn },
    () => input.executePrescription(recipe, claimed.claim),
    () => true,
  );
  if (!fenced.current) {
    return { accepted: false, reason: 'RLA claim fence expired', signal, recipe, claim: claimed.claim };
  }
  return { accepted: true, signal, recipe, claim: claimed.claim };
}
