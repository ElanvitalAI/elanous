// GUARDIAN-ORGANS-FOUR-4 — Wire key-renew for expired credentials through CLI self-refresh within one tick.

export type GuardianKeyRenewAction = 'key-renew';

export interface ExpiringCredential {
  readonly id: string;
  readonly provider?: string;
  readonly expiresAtMs: number | null;
  /** False for human-only logins covered by never_auto; CLI-owned credentials self-refresh locally. */
  readonly cliOwned?: boolean;
}

export interface GuardianKeyRenewActionRecord {
  readonly at: string;
  readonly action: GuardianKeyRenewAction;
  readonly target: string;
  readonly kind: 'key';
  readonly ok: boolean;
  readonly line: string;
}

export interface GuardianKeyRenewReceipt {
  readonly at: string;
  readonly action: GuardianKeyRenewAction;
  readonly target: string;
  readonly kind: 'key';
  readonly ok: boolean;
  readonly line: string;
  readonly undo?: string;
}

export interface GuardianKeyRenewOutcome {
  readonly action: GuardianKeyRenewAction;
  readonly target: string;
  readonly ok: boolean;
  readonly line: string;
  readonly newExpiresAtMs?: number | null;
  readonly actionRecorded: boolean;
  readonly receiptRecorded: boolean;
  readonly writeErrors: readonly string[];
}

export interface GuardianKeyRenewInput {
  readonly credentials: readonly ExpiringCredential[];
  readonly nowMs: number;
  /** Hours before expiry to renew (0 = expired only). Supplied by caller from guardian policy (`warn_h`). */
  readonly warnHours: number;
  /** Credentials protected by `never_auto`: key-renew must not touch them automatically. */
  readonly neverAutoTargets?: ReadonlySet<string>;
}

export interface GuardianKeyRenewPorts {
  readonly cliSelfRefresh: (cred: ExpiringCredential) => { readonly ok: boolean; readonly newExpiresAtMs?: number | null; readonly line: string };
  readonly recordAction: (entry: GuardianKeyRenewActionRecord) => void;
  readonly recordReceipt: (entry: GuardianKeyRenewReceipt) => void;
}

export interface GuardianKeyRenewTickResult {
  readonly at: string;
  readonly outcomes: readonly GuardianKeyRenewOutcome[];
  readonly renewedTargets: readonly string[];
  readonly skippedTargets: readonly string[];
  readonly failures: readonly string[];
}

function emitOutcome(
  ports: GuardianKeyRenewPorts,
  params: {
    readonly at: string;
    readonly target: string;
    readonly ok: boolean;
    readonly line: string;
    readonly newExpiresAtMs?: number | null;
    readonly undo?: string;
  },
): GuardianKeyRenewOutcome {
  const writeErrors: string[] = [];
  let actionRecorded = false;
  let receiptRecorded = false;

  try {
    ports.recordAction({
      at: params.at,
      action: 'key-renew',
      target: params.target,
      kind: 'key',
      ok: params.ok,
      line: params.line,
    });
    actionRecorded = true;
  } catch (err) {
    writeErrors.push(`action-record:key-renew:${params.target}:${err instanceof Error ? err.message : String(err)}`);
  }

  try {
    ports.recordReceipt({
      at: params.at,
      action: 'key-renew',
      target: params.target,
      kind: 'key',
      ok: params.ok,
      line: params.line,
      ...(params.undo ? { undo: params.undo } : {}),
    });
    receiptRecorded = true;
  } catch (err) {
    writeErrors.push(`receipt-record:key-renew:${params.target}:${err instanceof Error ? err.message : String(err)}`);
  }

  return {
    action: 'key-renew',
    target: params.target,
    ok: params.ok,
    line: params.line,
    ...(params.newExpiresAtMs !== undefined ? { newExpiresAtMs: params.newExpiresAtMs } : {}),
    actionRecorded,
    receiptRecorded,
    writeErrors,
  };
}

/**
 * Processes expired or soon-expiring credentials within a single guardian tick:
 * - Only credentials within `warnHours` of expiry (or already expired) enter `key-renew`.
 * - Credentials guarded by `never_auto` (or `cliOwned === false`) are refused without calling CLI self-refresh.
 * - Eligible credentials invoke CLI self-refresh and write both an action record and a fire-receipt, surfacing any errors.
 */
export function runGuardianKeyRenewTick(
  input: GuardianKeyRenewInput,
  ports: GuardianKeyRenewPorts,
): GuardianKeyRenewTickResult {
  const at = new Date(input.nowMs).toISOString();
  const windowMs = input.warnHours * 60 * 60_000;

  const outcomes: GuardianKeyRenewOutcome[] = [];
  const renewedTargets: string[] = [];
  const skippedTargets: string[] = [];
  const failures: string[] = [];

  for (const cred of input.credentials) {
    if (cred.expiresAtMs === null || cred.expiresAtMs - input.nowMs > windowMs) {
      skippedTargets.push(cred.id);
      continue;
    }

    if (cred.cliOwned === false || input.neverAutoTargets?.has(cred.id)) {
      const refused = emitOutcome(ports, {
        at,
        target: cred.id,
        ok: false,
        line: `refused: never_auto protects ${cred.id}`,
      });
      outcomes.push(refused);
      failures.push(...refused.writeErrors);
      continue;
    }

    let refreshRes: { readonly ok: boolean; readonly newExpiresAtMs?: number | null; readonly line: string };
    try {
      refreshRes = ports.cliSelfRefresh(cred);
    } catch (err) {
      refreshRes = { ok: false, line: `key-renew threw: ${err instanceof Error ? err.message : String(err)}` };
    }

    if (refreshRes.ok) {
      renewedTargets.push(cred.id);
    }
    const outcome = emitOutcome(ports, {
      at,
      target: cred.id,
      ok: refreshRes.ok,
      line: refreshRes.line,
      ...(refreshRes.newExpiresAtMs !== undefined ? { newExpiresAtMs: refreshRes.newExpiresAtMs } : {}),
      undo: `revert ${cred.id} via manual re-login if needed`,
    });
    outcomes.push(outcome);
    failures.push(...outcome.writeErrors);
  }

  return {
    at,
    outcomes,
    renewedTargets,
    skippedTargets,
    failures,
  };
}
