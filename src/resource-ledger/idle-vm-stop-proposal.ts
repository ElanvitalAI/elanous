// IDLE-VM-AUTO-STOP-PROPOSAL (0.4.12 P1):
// Detects cloud VMs with 0 active jobs for >= 30m, excludes protected VMs/roles,
// emits one-line OP approval proposals (never stopping without OP approval), and
// automatically records stops and subsequent restarts to a durable JSONL ledger.

import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';

export interface IdleVmStopPolicy {
  readonly schema: number;
  readonly policyId: string;
  readonly cellId: string;
  readonly idleThresholdMs: number;
  readonly proposalCooldownMs: number;
  readonly approverSeat: string;
  readonly requireOpApproval: boolean;
  readonly protectedRoles: readonly string[];
}

const DEFAULT_POLICY_PATH = resolve(
  import.meta.dir,
  '../../graphs/policies/idle-vm-auto-stop-proposal.yaml',
);

export function loadIdleVmStopPolicy(policyPath = DEFAULT_POLICY_PATH): IdleVmStopPolicy {
  const raw = parseYaml(readFileSync(policyPath, 'utf8')) as Partial<IdleVmStopPolicy> | null;
  if (!raw || typeof raw !== 'object') {
    throw new Error(`idle-vm-auto-stop-proposal policy invalid at ${policyPath}`);
  }
  if (
    typeof raw.idleThresholdMs !== 'number' ||
    !Number.isFinite(raw.idleThresholdMs) ||
    raw.idleThresholdMs <= 0 ||
    typeof raw.proposalCooldownMs !== 'number' ||
    !Number.isFinite(raw.proposalCooldownMs) ||
    raw.proposalCooldownMs <= 0
  ) {
    throw new Error(`idle-vm-auto-stop-proposal numeric fields invalid at ${policyPath}`);
  }
  return {
    schema: typeof raw.schema === 'number' ? raw.schema : 1,
    policyId: typeof raw.policyId === 'string' ? raw.policyId : 'idle-vm-auto-stop-proposal',
    cellId: typeof raw.cellId === 'string' ? raw.cellId : 'IDLE-VM-AUTO-STOP-PROPOSAL',
    idleThresholdMs: Math.floor(raw.idleThresholdMs),
    proposalCooldownMs: Math.floor(raw.proposalCooldownMs),
    approverSeat:
      typeof raw.approverSeat === 'string' && raw.approverSeat.trim()
        ? raw.approverSeat.trim()
        : 'OP',
    requireOpApproval: raw.requireOpApproval !== false,
    protectedRoles: Array.isArray(raw.protectedRoles)
      ? (raw.protectedRoles as string[]).map((r) => r.trim().toLowerCase()).filter(Boolean)
      : ['hq', 'gateway', 'relay', 'primary-db'],
  };
}

export interface VmActivityObservation {
  readonly vmId: string;
  readonly role?: string;
  readonly protected?: boolean;
  readonly running: boolean;
  readonly activeWorkCount: number;
  readonly continuousIdleMs: number;
  readonly rateUsdPerHour?: number | null;
}

export type VmExclusionReason =
  | 'not_running'
  | 'protected_list'
  | 'protected_flag'
  | 'protected_role'
  | 'active_work'
  | 'below_idle_threshold'
  | 'cooldown_active';

export interface IdleVmStopProposal {
  readonly proposalId: string;
  readonly vmId: string;
  readonly status: 'pending_op' | 'stopped' | 'declined';
  readonly idleMinutes: number;
  readonly estimatedHourlySavingsUsd: number | null;
  readonly approverSeat: string;
  readonly oneLinePrompt: string;
  readonly approveCommand: string;
  readonly createdAtMs: number;
  readonly decidedAtMs?: number;
  readonly decidedBy?: string;
}

export interface VmLifecycleLedgerEntry {
  readonly schema: number;
  readonly action: 'stopped' | 'restarted';
  readonly vmId: string;
  readonly proposalId?: string;
  readonly actor: string;
  readonly reason: string;
  readonly atMs: number;
}

export interface ProposeIdleStopsOutcome {
  readonly cellId: string;
  readonly proposed: readonly IdleVmStopProposal[];
  readonly excluded: readonly { readonly vmId: string; readonly reason: VmExclusionReason }[];
}

interface ProposalStoreSnapshot {
  readonly schema: number;
  readonly proposals: Record<string, IdleVmStopProposal>;
  readonly lastProposedAtByVm: Record<string, number>;
}

function readProposalStore(statePath?: string): ProposalStoreSnapshot {
  if (!statePath || !existsSync(statePath)) {
    return { schema: 1, proposals: {}, lastProposedAtByVm: {} };
  }
  try {
    const parsed = JSON.parse(readFileSync(statePath, 'utf8')) as Partial<ProposalStoreSnapshot>;
    return {
      schema: 1,
      proposals: parsed.proposals && typeof parsed.proposals === 'object' ? { ...parsed.proposals } : {},
      lastProposedAtByVm:
        parsed.lastProposedAtByVm && typeof parsed.lastProposedAtByVm === 'object'
          ? { ...parsed.lastProposedAtByVm }
          : {},
    };
  } catch {
    return { schema: 1, proposals: {}, lastProposedAtByVm: {} };
  }
}

function writeProposalStore(statePath: string, store: ProposalStoreSnapshot): void {
  mkdirSync(dirname(statePath), { recursive: true });
  const tmp = `${statePath}.tmp-${process.pid}-${Date.now()}`;
  writeFileSync(tmp, JSON.stringify(store, null, 2) + '\n', 'utf8');
  renameSync(tmp, statePath);
}

function appendLifecycleEntry(ledgerPath: string, entry: VmLifecycleLedgerEntry): void {
  mkdirSync(dirname(ledgerPath), { recursive: true });
  appendFileSync(ledgerPath, JSON.stringify(entry) + '\n', 'utf8');
}

export function readVmLifecycleLedger(ledgerPath: string): readonly VmLifecycleLedgerEntry[] {
  if (!existsSync(ledgerPath)) return [];
  const raw = readFileSync(ledgerPath, 'utf8').trim();
  if (!raw) return [];
  return raw
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => JSON.parse(line) as VmLifecycleLedgerEntry);
}

/**
 * Evaluate running VMs and generate one-line OP stop proposals for those idle >= 30m with 0 work,
 * skipping all protected VMs/roles and respecting per-VM proposal cooldown.
 */
export function proposeIdleVmStops(
  observations: readonly VmActivityObservation[],
  protectedVmIds: readonly string[],
  nowMs: number,
  opts?: { readonly policy?: IdleVmStopPolicy; readonly statePath?: string },
): ProposeIdleStopsOutcome {
  const policy = opts?.policy ?? loadIdleVmStopPolicy();
  const protectedSet = new Set(protectedVmIds.map((v) => v.trim().toLowerCase()));
  const protectedRoles = new Set(policy.protectedRoles);
  const store = readProposalStore(opts?.statePath);

  const proposed: IdleVmStopProposal[] = [];
  const excluded: Array<{ readonly vmId: string; readonly reason: VmExclusionReason }> = [];

  for (const obs of observations) {
    const normId = obs.vmId.trim().toLowerCase();
    if (!obs.running) {
      excluded.push({ vmId: obs.vmId, reason: 'not_running' });
      continue;
    }
    if (protectedSet.has(normId)) {
      excluded.push({ vmId: obs.vmId, reason: 'protected_list' });
      continue;
    }
    if (obs.protected) {
      excluded.push({ vmId: obs.vmId, reason: 'protected_flag' });
      continue;
    }
    if (obs.role && protectedRoles.has(obs.role.trim().toLowerCase())) {
      excluded.push({ vmId: obs.vmId, reason: 'protected_role' });
      continue;
    }
    if (obs.activeWorkCount > 0) {
      excluded.push({ vmId: obs.vmId, reason: 'active_work' });
      continue;
    }
    if (obs.continuousIdleMs < policy.idleThresholdMs) {
      excluded.push({ vmId: obs.vmId, reason: 'below_idle_threshold' });
      continue;
    }

    const lastAt = store.lastProposedAtByVm[obs.vmId];
    if (lastAt !== undefined && nowMs - lastAt < policy.proposalCooldownMs) {
      excluded.push({ vmId: obs.vmId, reason: 'cooldown_active' });
      continue;
    }

    const idleMinutes = Math.floor(obs.continuousIdleMs / 60_000);
    const idHash = createHash('sha256')
      .update(`${obs.vmId}:${nowMs}`)
      .digest('hex')
      .slice(0, 10);
    const proposalId = `vmstop-${obs.vmId}-${idHash}`;
    const rate =
      typeof obs.rateUsdPerHour === 'number' && Number.isFinite(obs.rateUsdPerHour)
        ? obs.rateUsdPerHour
        : null;
    const savingsText = rate !== null ? ` ($${rate}/h saved)` : '';
    const approveCommand = `eln vm stop-approve ${proposalId}`;
    const oneLinePrompt = `[IDLE VM STOP] ${obs.vmId} idle ${idleMinutes}m (work=0)${savingsText} -> ${policy.approverSeat} approve: ${approveCommand}`;

    const prop: IdleVmStopProposal = {
      proposalId,
      vmId: obs.vmId,
      status: 'pending_op',
      idleMinutes,
      estimatedHourlySavingsUsd: rate,
      approverSeat: policy.approverSeat,
      oneLinePrompt,
      approveCommand,
      createdAtMs: nowMs,
    };

    store.proposals[proposalId] = prop;
    store.lastProposedAtByVm[obs.vmId] = nowMs;
    proposed.push(prop);
  }

  if (opts?.statePath) {
    writeProposalStore(opts.statePath, store);
  }

  return {
    cellId: policy.cellId,
    proposed,
    excluded,
  };
}

/**
 * Apply an OP approval or decline decision to a pending idle-VM stop proposal.
 * Refuses non-OP actors fail-closed; on approval invokes `stopVm` and appends to the lifecycle ledger.
 */
export async function applyOpStopDecision(opts: {
  readonly statePath: string;
  readonly restartLedgerPath: string;
  readonly proposalId: string;
  readonly decision: 'approve' | 'decline';
  readonly actor: string;
  readonly nowMs: number;
  readonly stopVm: (vmId: string) => Promise<void>;
  readonly policy?: IdleVmStopPolicy;
}): Promise<IdleVmStopProposal> {
  const policy = opts.policy ?? loadIdleVmStopPolicy();
  if (policy.requireOpApproval && opts.actor.trim() !== policy.approverSeat) {
    throw new Error(
      `idle-vm-stop: actor '${opts.actor}' is not authorized approver '${policy.approverSeat}'`,
    );
  }
  const store = readProposalStore(opts.statePath);
  const existing = store.proposals[opts.proposalId];
  if (!existing) {
    throw new Error(`idle-vm-stop: unknown proposal '${opts.proposalId}'`);
  }
  if (existing.status !== 'pending_op') {
    throw new Error(`idle-vm-stop: proposal '${opts.proposalId}' already ${existing.status}`);
  }

  if (opts.decision === 'decline') {
    const declined: IdleVmStopProposal = {
      ...existing,
      status: 'declined',
      decidedAtMs: opts.nowMs,
      decidedBy: opts.actor,
    };
    store.proposals[opts.proposalId] = declined;
    writeProposalStore(opts.statePath, store);
    return declined;
  }

  await opts.stopVm(existing.vmId);
  const stopped: IdleVmStopProposal = {
    ...existing,
    status: 'stopped',
    decidedAtMs: opts.nowMs,
    decidedBy: opts.actor,
  };
  store.proposals[opts.proposalId] = stopped;
  writeProposalStore(opts.statePath, store);

  appendLifecycleEntry(opts.restartLedgerPath, {
    schema: policy.schema,
    action: 'stopped',
    vmId: existing.vmId,
    proposalId: existing.proposalId,
    actor: opts.actor,
    reason: `op_approved_idle_${existing.idleMinutes}m`,
    atMs: opts.nowMs,
  });

  return stopped;
}

/**
 * Automatically record a subsequent VM restart in the durable lifecycle ledger.
 */
export function recordVmRestart(opts: {
  readonly restartLedgerPath: string;
  readonly vmId: string;
  readonly actor: string;
  readonly reason: string;
  readonly nowMs: number;
  readonly proposalId?: string;
  readonly policy?: IdleVmStopPolicy;
}): VmLifecycleLedgerEntry {
  const policy = opts.policy ?? loadIdleVmStopPolicy();
  const entry: VmLifecycleLedgerEntry = {
    schema: policy.schema,
    action: 'restarted',
    vmId: opts.vmId,
    ...(opts.proposalId !== undefined ? { proposalId: opts.proposalId } : {}),
    actor: opts.actor,
    reason: opts.reason,
    atMs: opts.nowMs,
  };
  appendLifecycleEntry(opts.restartLedgerPath, entry);
  return entry;
}
