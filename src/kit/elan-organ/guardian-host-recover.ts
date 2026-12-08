// GUARDIAN-ORGANS-FOUR-2 — Wire host-recover for unresponsive hosts within one tick.

export type GuardianHostRecoverAction = 'host-recover';

export interface HostProbeSnapshot {
  readonly host: string;
  readonly reachable: boolean;
  readonly unreachableSinceMs?: number | null;
  readonly reason?: string;
  /** Scheduled maintenance / reserved hosts stay untouched by auto-recovery. */
  readonly reserved?: boolean;
  /** HQ hosts require human/never_auto guardrails before automated recovery. */
  readonly hq?: boolean;
}

export interface GuardianHostRecoverActionRecord {
  readonly at: string;
  readonly action: GuardianHostRecoverAction;
  readonly target: string;
  readonly kind: 'host';
  readonly ok: boolean;
  readonly line: string;
}

export interface GuardianHostRecoverReceipt {
  readonly at: string;
  readonly action: GuardianHostRecoverAction;
  readonly target: string;
  readonly kind: 'host';
  readonly ok: boolean;
  readonly line: string;
  readonly undo?: string;
}

export interface GuardianHostRecoverOutcome {
  readonly action: GuardianHostRecoverAction;
  readonly target: string;
  readonly ok: boolean;
  readonly line: string;
  readonly actionRecorded: boolean;
  readonly receiptRecorded: boolean;
  readonly writeErrors: readonly string[];
}

export interface GuardianHostRecoverInput {
  readonly hosts: readonly HostProbeSnapshot[];
  readonly nowMs: number;
  /** Minimum unresponsive duration before `host-recover` fires (default 0 = immediate). */
  readonly unreachableAfterMs?: number;
  /** Hosts protected by `never_auto`: `host-recover` must not recover them automatically. */
  readonly neverAutoHosts?: ReadonlySet<string>;
}

export interface GuardianHostRecoverPorts {
  readonly recoverHost: (host: HostProbeSnapshot) => { readonly ok: boolean; readonly line: string; readonly undo?: string };
  readonly recordAction: (entry: GuardianHostRecoverActionRecord) => void;
  readonly recordReceipt: (entry: GuardianHostRecoverReceipt) => void;
}

export interface GuardianHostRecoverTickResult {
  readonly at: string;
  readonly outcomes: readonly GuardianHostRecoverOutcome[];
  readonly recoveredHosts: readonly string[];
  readonly skippedHosts: readonly string[];
  readonly failures: readonly string[];
}

function emitOutcome(
  ports: GuardianHostRecoverPorts,
  params: {
    readonly at: string;
    readonly target: string;
    readonly ok: boolean;
    readonly line: string;
    readonly undo?: string;
  },
): GuardianHostRecoverOutcome {
  const writeErrors: string[] = [];
  let actionRecorded = false;
  let receiptRecorded = false;

  try {
    ports.recordAction({
      at: params.at,
      action: 'host-recover',
      target: params.target,
      kind: 'host',
      ok: params.ok,
      line: params.line,
    });
    actionRecorded = true;
  } catch (err) {
    writeErrors.push(`action-record:host-recover:${params.target}:${err instanceof Error ? err.message : String(err)}`);
  }

  try {
    ports.recordReceipt({
      at: params.at,
      action: 'host-recover',
      target: params.target,
      kind: 'host',
      ok: params.ok,
      line: params.line,
      ...(params.undo ? { undo: params.undo } : {}),
    });
    receiptRecorded = true;
  } catch (err) {
    writeErrors.push(`receipt-record:host-recover:${params.target}:${err instanceof Error ? err.message : String(err)}`);
  }

  return {
    action: 'host-recover',
    target: params.target,
    ok: params.ok,
    line: params.line,
    actionRecorded,
    receiptRecorded,
    writeErrors,
  };
}

function isUnresponsivePastThreshold(
  host: HostProbeSnapshot,
  nowMs: number,
  unreachableAfterMs: number,
): boolean {
  if (host.reachable || host.reserved) return false;
  if (unreachableAfterMs <= 0) return true;
  if (typeof host.unreachableSinceMs !== 'number' || !Number.isFinite(host.unreachableSinceMs)) return false;
  return nowMs - host.unreachableSinceMs >= unreachableAfterMs;
}

/**
 * Processes unresponsive hosts within a single guardian tick:
 * - Healthy (`reachable: true`), `reserved`, or not-yet-past-threshold hosts are skipped cleanly.
 * - `never_auto` or HQ hosts (`host.hq === true`) are refused without calling `recoverHost`,
 *   while still recording the refusal action and fire-receipt.
 * - Eligible unresponsive hosts invoke `recoverHost` and write both an action record and a fire-receipt
 *   within one tick, surfacing any write errors.
 */
export function runGuardianHostRecoverTick(
  input: GuardianHostRecoverInput,
  ports: GuardianHostRecoverPorts,
): GuardianHostRecoverTickResult {
  const at = new Date(input.nowMs).toISOString();
  const unreachableAfterMs = input.unreachableAfterMs ?? 0;

  const outcomes: GuardianHostRecoverOutcome[] = [];
  const recoveredHosts: string[] = [];
  const skippedHosts: string[] = [];
  const failures: string[] = [];

  for (const host of input.hosts) {
    if (!isUnresponsivePastThreshold(host, input.nowMs, unreachableAfterMs)) {
      skippedHosts.push(host.host);
      continue;
    }

    if (host.hq === true || input.neverAutoHosts?.has(host.host)) {
      const refused = emitOutcome(ports, {
        at,
        target: host.host,
        ok: false,
        line: `refused: never_auto protects ${host.host}`,
      });
      outcomes.push(refused);
      failures.push(...refused.writeErrors);
      continue;
    }

    let recoverRes: { readonly ok: boolean; readonly line: string; readonly undo?: string };
    try {
      recoverRes = ports.recoverHost(host);
    } catch (err) {
      recoverRes = { ok: false, line: `host-recover threw: ${err instanceof Error ? err.message : String(err)}` };
    }

    if (recoverRes.ok) {
      recoveredHosts.push(host.host);
    }

    const outcome = emitOutcome(ports, {
      at,
      target: host.host,
      ok: recoverRes.ok,
      line: recoverRes.line,
      undo: recoverRes.undo ?? `revert recovery hold on ${host.host} if host answers healthy`,
    });
    outcomes.push(outcome);
    failures.push(...outcome.writeErrors);
  }

  return {
    at,
    outcomes,
    recoveredHosts,
    skippedHosts,
    failures,
  };
}
