import type { GoalContract } from '../goal-contract/index.js';
import type { SupplyContracts } from './contracts.js';
import type { SupplyRequisition, SupplyTier, SupplyWorkKind } from './schema.js';

export interface GoalRequisitionInput {
  readonly goalId: string;
  readonly cellId?: string;
  readonly requester?: string;
  readonly purpose?: string;
  readonly workKind?: SupplyWorkKind;
  readonly contract?: GoalContract;
  readonly budgetCapUsd?: number;
  readonly tier?: SupplyTier;
  readonly interruptible?: boolean;
  readonly credentials?: readonly string[];
  readonly requisitionId?: string;
}

function inferWorkKind(contract: GoalContract | undefined, explicit?: SupplyWorkKind): SupplyWorkKind {
  if (explicit) return explicit;
  const device = contract?.sim?.device;
  if (device === 'browser') return 'browser';
  if (contract?.core.some((c) => c.proof.kind === 'sim') && device === 'elan') return 'sim';
  return 'implement';
}

function inferCredentials(contract: GoalContract | undefined, workKind: SupplyWorkKind): string[] {
  const creds = new Set<string>();
  if (workKind === 'implement' || workKind === 'pwa-build') creds.add('gh');
  if (workKind === 'pwa-build') creds.add('npm');
  if (contract) {
    for (const c of contract.core) {
      if (c.security4 === 'authz' || c.security4 === 'exec-approval') creds.add('gh');
    }
  }
  return [...creds];
}

function inferTier(workKind: SupplyWorkKind, explicit?: SupplyTier): SupplyTier {
  if (explicit) return explicit;
  if (workKind === 'immune') return 'immune';
  if (workKind === 'judge' || workKind === 'review') return 'supervisor';
  return 'supply';
}

/** Auto-generate a valid SupplyRequisition directly from a GoalContract and batch goal metadata. */
export function requisitionFromGoalContract(
  input: GoalRequisitionInput,
  contracts: SupplyContracts,
): SupplyRequisition {
  const workKind = inferWorkKind(input.contract, input.workKind);
  const spec = contracts.workKinds[workKind];
  const needsIsolated =
    spec.isolatedUniverse ||
    Boolean(input.contract?.sim) ||
    Boolean(input.contract?.universe?.length);
  const credentials = input.credentials ? [...input.credentials] : inferCredentials(input.contract, workKind);
  const concurrency = Math.max(
    1,
    Math.min(4, input.contract?.proof_budget?.seeds ?? 1),
  );
  const calls = spec.defaultCalls + (input.contract?.core.length ?? 1) * 2;
  const tokens = spec.defaultTokens + (input.contract?.edges.length ?? 0) * 15_000;
  const cleanGoal = input.goalId.trim().replace(/[^A-Za-z0-9._:-]+/gu, '-');

  return {
    schemaVersion: 'supply-requisition@1',
    requisitionId: input.requisitionId ?? `req_${cleanGoal}`,
    requester: input.requester ?? 'DSP',
    purpose: input.purpose ?? `Execute goal ${input.goalId}`,
    goalId: input.goalId,
    ...(input.cellId ? { cellId: input.cellId } : {}),
    workKind,
    body: {
      kinds: [...spec.preferredBodies],
      resources: {
        cpu: spec.defaultCpu,
        memoryMb: spec.defaultMemoryMb,
        diskMb: spec.defaultDiskMb,
      },
      workspace: {
        repoRequired: spec.repoRequired,
        worktreeRequired: spec.worktreeRequired,
      },
      capabilities: {
        network: spec.network,
        gpu: false,
        isolatedUniverse: needsIsolated,
      },
    },
    brain: {
      capabilities: {
        toolCalling: spec.toolCalling,
        longContext: spec.longContext,
        codingTier: spec.defaultCodingTier,
      },
      forbid: [],
      budgetCapUsd: input.budgetCapUsd ?? 10,
      estimatedCalls: calls,
      estimatedTokens: tokens,
    },
    credentials,
    schedule: {
      maxDurationMin: spec.defaultDurationMin,
      interruptible: input.interruptible ?? false,
    },
    concurrency,
    tier: inferTier(workKind, input.tier),
  };
}
