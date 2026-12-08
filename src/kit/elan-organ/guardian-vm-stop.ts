// GUARDIAN-ORGANS-FOUR-1 — Wire vm-stop to draining cloud leases and lease-close within one tick.
import {
  closeVerdict,
  vmLeaseRows,
  type CloudState,
  type LeaseLike,
} from '../res-organs/index.js';

type Row = Parameters<typeof closeVerdict>[0];

export type GuardianVmStopAction = 'vm-stop' | 'lease-close';

export interface GuardianOrganActionRecord {
  readonly at: string;
  readonly action: GuardianVmStopAction;
  readonly target: string;
  readonly leaseId: string;
  readonly host: string;
  readonly kind: 'vm-host' | 'vm-lease';
  readonly ok: boolean;
  readonly line: string;
}

export interface GuardianOrganReceipt {
  readonly at: string;
  readonly action: GuardianVmStopAction;
  readonly target: string;
  readonly kind: 'vm-host' | 'vm-lease';
  readonly ok: boolean;
  readonly line: string;
  readonly undo?: string;
}

export interface GuardianVmStopOutcome {
  readonly action: GuardianVmStopAction;
  readonly leaseId: string;
  readonly host: string;
  readonly ok: boolean;
  readonly line: string;
  readonly actionRecorded: boolean;
  readonly receiptRecorded: boolean;
  readonly writeErrors: readonly string[];
}

export interface GuardianVmStopInput {
  readonly leases: readonly LeaseLike[];
  readonly cloud: ReadonlyMap<string, CloudState> | null;
  readonly nowMs: number;
  readonly drainStaleMin: number;
  /** Hosts protected by `never_auto` fences: `vm-stop` must not touch them. */
  readonly neverAutoHosts?: ReadonlySet<string>;
}

export interface GuardianVmStopPorts {
  readonly stopVm: (host: string, lease: LeaseLike) => { readonly ok: boolean; readonly cloudAfter?: CloudState; readonly line: string };
  readonly closeLease: (lease: LeaseLike, note: string, undo: string) => { readonly ok: boolean; readonly line: string };
  readonly recordAction: (entry: GuardianOrganActionRecord) => void;
  readonly recordReceipt: (entry: GuardianOrganReceipt) => void;
}

export interface GuardianVmStopTickResult {
  readonly at: string;
  readonly outcomes: readonly GuardianVmStopOutcome[];
  readonly stoppedHosts: readonly string[];
  readonly closedLeases: readonly string[];
  readonly failures: readonly string[];
}

function emitOutcome(
  ports: GuardianVmStopPorts,
  params: {
    readonly at: string;
    readonly action: GuardianVmStopAction;
    readonly target: string;
    readonly leaseId: string;
    readonly host: string;
    readonly kind: 'vm-host' | 'vm-lease';
    readonly ok: boolean;
    readonly line: string;
    readonly undo?: string;
  },
): GuardianVmStopOutcome {
  const writeErrors: string[] = [];
  let actionRecorded = false;
  let receiptRecorded = false;

  try {
    ports.recordAction({
      at: params.at,
      action: params.action,
      target: params.target,
      leaseId: params.leaseId,
      host: params.host,
      kind: params.kind,
      ok: params.ok,
      line: params.line,
    });
    actionRecorded = true;
  } catch (err) {
    writeErrors.push(`action-record:${params.action}:${params.leaseId}:${err instanceof Error ? err.message : String(err)}`);
  }

  try {
    ports.recordReceipt({
      at: params.at,
      action: params.action,
      target: params.target,
      kind: params.kind,
      ok: params.ok,
      line: params.line,
      ...(params.undo ? { undo: params.undo } : {}),
    });
    receiptRecorded = true;
  } catch (err) {
    writeErrors.push(`receipt-record:${params.action}:${params.leaseId}:${err instanceof Error ? err.message : String(err)}`);
  }

  return {
    action: params.action,
    leaseId: params.leaseId,
    host: params.host,
    ok: params.ok,
    line: params.line,
    actionRecorded,
    receiptRecorded,
    writeErrors,
  };
}

/**
 * Processes draining cloud leases within a single guardian tick:
 * - If a draining lease's cloud VM is `running` (and not `never_auto`), executes `vm-stop` first,
 *   records its action & receipt, and then immediately evaluates and runs `lease-close` in the same tick.
 * - If `vm-stop` fails or `never_auto` applies, `lease-close` refuses cleanly (never closes blind).
 * - Every `vm-stop` and `lease-close` emits a separate outcome even when both occur in the same tick.
 */
export function runGuardianVmStopTick(
  input: GuardianVmStopInput,
  ports: GuardianVmStopPorts,
): GuardianVmStopTickResult {
  const at = new Date(input.nowMs).toISOString();
  const leaseById = new Map(input.leases.map((lease) => [lease.id, lease]));
  const rows = vmLeaseRows(input.leases, input.cloud, input.nowMs, { drainStaleMin: input.drainStaleMin });

  const outcomes: GuardianVmStopOutcome[] = [];
  const stoppedHosts: string[] = [];
  const closedLeases: string[] = [];
  const failures: string[] = [];

  for (const row of rows) {
    const lease = leaseById.get(row.id);
    if (!lease) continue;
    const host = String(row.facts.host);
    let currentRow: Row = row;

    if (row.facts.cloud === 'running') {
      if (input.neverAutoHosts?.has(host)) {
        const refused = emitOutcome(ports, {
          at,
          action: 'vm-stop',
          target: host,
          leaseId: row.id,
          host,
          kind: 'vm-host',
          ok: false,
          line: `refused: never_auto protects ${host}`,
        });
        outcomes.push(refused);
        failures.push(...refused.writeErrors);
      } else {
        let stopRes: { readonly ok: boolean; readonly cloudAfter?: CloudState; readonly line: string };
        try {
          stopRes = ports.stopVm(host, lease);
        } catch (err) {
          stopRes = { ok: false, line: `vm-stop threw: ${err instanceof Error ? err.message : String(err)}` };
        }
        if (stopRes.ok) {
          stoppedHosts.push(host);
          currentRow = {
            ...row,
            facts: { ...row.facts, cloud: stopRes.cloudAfter ?? 'stopped' },
          };
        }
        const stopOutcome = emitOutcome(ports, {
          at,
          action: 'vm-stop',
          target: host,
          leaseId: row.id,
          host,
          kind: 'vm-host',
          ok: stopRes.ok,
          line: stopRes.line,
          undo: `restart ${host} only on explicit demand`,
        });
        outcomes.push(stopOutcome);
        failures.push(...stopOutcome.writeErrors);
      }
    }

    const verdict = closeVerdict(currentRow);
    if (!verdict.ok) {
      const closeFail = emitOutcome(ports, {
        at,
        action: 'lease-close',
        target: row.id,
        leaseId: row.id,
        host,
        kind: 'vm-lease',
        ok: false,
        line: verdict.why,
      });
      outcomes.push(closeFail);
      failures.push(...closeFail.writeErrors);
      continue;
    }

    let closeRes: { readonly ok: boolean; readonly line: string };
    try {
      closeRes = ports.closeLease(lease, verdict.note, verdict.undo);
    } catch (err) {
      closeRes = { ok: false, line: `lease-close threw: ${err instanceof Error ? err.message : String(err)}` };
    }
    if (closeRes.ok) {
      closedLeases.push(row.id);
    }
    const closeOutcome = emitOutcome(ports, {
      at,
      action: 'lease-close',
      target: row.id,
      leaseId: row.id,
      host,
      kind: 'vm-lease',
      ok: closeRes.ok,
      line: closeRes.line,
      undo: verdict.undo,
    });
    outcomes.push(closeOutcome);
    failures.push(...closeOutcome.writeErrors);
  }

  return {
    at,
    outcomes,
    stoppedHosts,
    closedLeases,
    failures,
  };
}
