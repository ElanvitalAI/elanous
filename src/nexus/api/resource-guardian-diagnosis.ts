import { mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { redactSecretText } from '../../debug/log.js';
import { gp } from '../../guardian-agent/def.js';
import {
  getLatestResourceFailure,
  getLatestResourceSnapshot,
  type ResourceReconcileSnapshot,
} from '../../resource-ledger/guardian-reconcile.js';
import { jsonResponse } from './json-response.js';

export const safeGuardianText = (text: string) =>
  redactSecretText(text)
    .split(/(\s+)/u)
    .map((part) => (part.includes('/') ? '[path]' : part))
    .join('');

export type SupervisorHealthState = 'ok' | 'broken' | 'dead' | 'bad' | 'stale' | 'unknown';

export interface ResourceSupervisorInput {
  readonly id: string;
  readonly status: SupervisorHealthState;
  readonly via?: 'trigger' | 'beat';
  readonly owner?: string | null;
  readonly lastAt?: string | null;
  readonly lastStatus?: string | null;
  readonly reason?: string | null;
  readonly cadenceMin?: number | null;
}

export interface ResourceSupervisorRecoveryPath {
  readonly isolated: true;
  readonly mode: 'supervisor-restart' | 'none';
  readonly action: string;
  readonly allowsCleanupSideEffects: false;
}

export interface ResourceSupervisorDiagnosis {
  readonly id: string;
  readonly status: SupervisorHealthState;
  readonly broken: boolean;
  readonly attributableReason: string;
  readonly owner: string | null;
  readonly via: 'trigger' | 'beat';
  readonly lastAt: string | null;
  readonly tickAgeMin: number | null;
  readonly cadenceMin: number;
  readonly tickWithinCadence: boolean | null;
  readonly recoveryPath: ResourceSupervisorRecoveryPath;
}

export interface ResourceGuardianApiDeps {
  readonly getSnapshot?: () => ResourceReconcileSnapshot | null;
  readonly getFailure?: () => { readonly reason: string; readonly failedAt: string } | null;
  readonly supervisors?: readonly ResourceSupervisorInput[];
  readonly now?: () => Date;
  readonly cadenceMin?: number;
}

export interface IsolatedSupervisorRestartInput {
  readonly supervisor: ResourceSupervisorInput;
  readonly stateDir?: string;
  readonly now?: () => Date;
  readonly cadenceMin?: number;
  readonly restartTick: (
    isolatedRoot: string,
  ) =>
    | Promise<{ readonly ok: boolean; readonly tickAt: string; readonly reason?: string }>
    | { readonly ok: boolean; readonly tickAt: string; readonly reason?: string };
}

export interface IsolatedSupervisorRestartResult {
  readonly recovered: boolean;
  readonly isolatedRoot: string;
  readonly before: ResourceSupervisorDiagnosis;
  readonly after: ResourceSupervisorDiagnosis;
  readonly recoveredFrom: string | null;
  readonly cleanupSideEffects: 0;
}

function defaultLeaseCadenceMin(): number {
  return gp('lease_every_min');
}

/** Attribute a supervisor's broken/stale/healthy status and isolated recovery path without mutating live state. */
export function diagnoseResourceSupervisor(
  input: ResourceSupervisorInput,
  options: { readonly now?: Date; readonly cadenceMin?: number } = {},
): ResourceSupervisorDiagnosis {
  const now = options.now ?? new Date();
  const cadenceMin = input.cadenceMin ?? options.cadenceMin ?? defaultLeaseCadenceMin();
  const lastMs = input.lastAt ? Date.parse(input.lastAt) : Number.NaN;
  const tickAgeMin = Number.isFinite(lastMs)
    ? Math.max(0, Math.round(((now.getTime() - lastMs) / 60_000) * 100) / 100)
    : null;
  const tickWithinCadence = tickAgeMin !== null ? tickAgeMin <= cadenceMin : false;
  const broken = input.status === 'broken' || input.status === 'dead' || input.lastStatus === 'exception';

  const rawReason =
    input.reason && input.reason.trim()
      ? (input.reason.trim().startsWith(input.id)
          ? input.reason.trim()
          : `${input.id}: ${input.reason.trim()}`)
      : broken
        ? `${input.id} supervisor ${input.status}${input.lastStatus ? ` (${input.lastStatus})` : ''}`
        : !tickWithinCadence
          ? `${input.id} tick stale (${tickAgeMin === null ? 'no tick recorded' : `${tickAgeMin}m > ${cadenceMin}m`})`
          : `${input.id} healthy (${tickAgeMin}m <= ${cadenceMin}m)`;

  const needsRecovery = broken || input.status === 'bad' || input.status === 'stale' || !tickWithinCadence;
  return {
    id: input.id,
    status: input.status,
    broken,
    attributableReason: safeGuardianText(rawReason),
    owner: input.owner ?? null,
    via: input.via ?? 'trigger',
    lastAt: input.lastAt ?? null,
    tickAgeMin,
    cadenceMin,
    tickWithinCadence,
    recoveryPath: {
      isolated: true,
      mode: needsRecovery ? 'supervisor-restart' : 'none',
      action: needsRecovery ? `restart ${input.id} in isolated supervisor lane` : 'no recovery needed',
      allowsCleanupSideEffects: false,
    },
  };
}

/**
 * Restart a broken supervisor in an isolated state directory (zero cleanup/production side effects)
 * and verify the post-restart tick lands within the policy cadence (e.g. lease_every_min = 15m).
 */
export async function restartBrokenSupervisorRecovery(
  input: IsolatedSupervisorRestartInput,
): Promise<IsolatedSupervisorRestartResult> {
  const nowFn = input.now ?? (() => new Date());
  const before = diagnoseResourceSupervisor(input.supervisor, {
    now: nowFn(),
    ...(input.cadenceMin !== undefined ? { cadenceMin: input.cadenceMin } : {}),
  });

  const isolatedRoot =
    input.stateDir ??
    join(tmpdir(), `res-supervisor-recovery-${input.supervisor.id.replace(/[^a-z0-9_-]+/giu, '-')}`);
  mkdirSync(isolatedRoot, { recursive: true });

  let tick: { readonly ok: boolean; readonly tickAt: string; readonly reason?: string };
  try {
    tick = await input.restartTick(isolatedRoot);
  } catch (error) {
    tick = {
      ok: false,
      tickAt: input.supervisor.lastAt ?? nowFn().toISOString(),
      reason: error instanceof Error ? error.message : String(error),
    };
  }

  const after = diagnoseResourceSupervisor(
    {
      ...input.supervisor,
      status: tick.ok ? 'ok' : 'broken',
      lastStatus: tick.ok ? 'done' : 'exception',
      lastAt: tick.tickAt,
      reason: tick.reason ?? null,
    },
    {
      now: nowFn(),
      ...(input.cadenceMin !== undefined ? { cadenceMin: input.cadenceMin } : {}),
    },
  );
  const recovered = !after.broken && after.tickWithinCadence === true;

  return {
    recovered,
    isolatedRoot,
    before,
    after,
    recoveredFrom: recovered && before.broken ? before.attributableReason : null,
    cleanupSideEffects: 0,
  };
}

/** Project guardian health and optional attributable supervisor diagnosis without triggering collection or cleanup. */
export function projectResourceGuardianStatus(deps: ResourceGuardianApiDeps = {}): Response {
  const snapshot = (deps.getSnapshot ?? getLatestResourceSnapshot)();
  const failure = (deps.getFailure ?? getLatestResourceFailure)();
  const hasSupervisors = deps.supervisors !== undefined;
  const now = (deps.now ?? (() => new Date()))();
  const diagnoses = hasSupervisors
    ? deps.supervisors!.map((sup) =>
        diagnoseResourceSupervisor(sup, {
          now,
          ...(deps.cadenceMin !== undefined ? { cadenceMin: deps.cadenceMin } : {}),
        }),
      )
    : [];
  const brokenDiag =
    diagnoses.find((d) => d.id === 'res-burst-lease' && (d.broken || !d.tickWithinCadence)) ??
    diagnoses.find((d) => d.broken) ??
    diagnoses.find((d) => !d.tickWithinCadence) ??
    diagnoses.find((d) => d.id === 'res-burst-lease') ??
    diagnoses[0] ??
    null;
  const anyBroken = diagnoses.some((d) => d.broken);

  const supervisorFields = hasSupervisors
    ? {
        broken: anyBroken,
        supervisor: brokenDiag,
        supervisors: diagnoses,
        recoveryPath: brokenDiag?.recoveryPath ?? {
          isolated: true as const,
          mode: 'none' as const,
          action: 'no recovery needed',
          allowsCleanupSideEffects: false as const,
        },
      }
    : {};

  if (!snapshot) {
    const baseState = anyBroken ? 'broken' : failure ? 'failed' : 'pending';
    const baseReason = anyBroken && brokenDiag
      ? brokenDiag.attributableReason
      : failure
        ? safeGuardianText(failure.reason)
        : brokenDiag && !brokenDiag.tickWithinCadence
          ? brokenDiag.attributableReason
          : 'guardian-has-not-reconciled';
    return jsonResponse({
      state: baseState,
      stale: true,
      observedAt: null,
      staleReason: baseReason,
      ...(failure ? { lastFailureAt: failure.failedAt } : {}),
      findings: [],
      cleanup: { reaped: 0, skipped: 0, errors: 0 },
      ...supervisorFields,
    });
  }

  const state = anyBroken ? 'broken' : snapshot.stale ? 'stale' : 'ready';
  const stale = anyBroken ? true : snapshot.stale;
  const staleReason = anyBroken && brokenDiag
    ? brokenDiag.attributableReason
    : snapshot.staleReason
      ? safeGuardianText(snapshot.staleReason)
      : brokenDiag && !brokenDiag.tickWithinCadence
        ? brokenDiag.attributableReason
        : undefined;

  return jsonResponse({
    state,
    stale,
    observedAt: snapshot.observedAt,
    ...(staleReason ? { staleReason } : {}),
    ...(snapshot.lastFailureAt ? { lastFailureAt: snapshot.lastFailureAt } : {}),
    findings: snapshot.findings.map((finding) => ({
      kind: finding.kind,
      host: finding.host,
      id: finding.id,
      ...('fp' in finding && finding.fp ? { fp: finding.fp } : {}),
      detail: safeGuardianText(finding.detail),
      action: finding.action,
    })),
    cleanup: {
      reaped: snapshot.cleanup.reaped.length,
      skipped: snapshot.cleanup.skipped.length,
      errors: snapshot.cleanup.errors.length,
    },
    releaseReservation: {
      status: snapshot.releaseReservation.status,
      reason:
        'reason' in snapshot.releaseReservation
          ? safeGuardianText(snapshot.releaseReservation.reason)
          : 'free',
    },
    ...supervisorFields,
  });
}
