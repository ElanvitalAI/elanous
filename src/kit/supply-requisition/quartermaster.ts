import type { BodyContract, BrainContract, SupplyContracts } from './contracts.js';
import {
  computeVarianceCalibration,
  type SupplyLedgerRow,
  type SupplyReceipt,
} from './ledger.js';
import {
  parseSupplyRequisition,
  type SupplyBodyKind,
  type SupplyCodingTier,
  type SupplyRequisition,
} from './schema.js';

export interface SupplyDowngradeSuggestion {
  readonly body: SupplyBodyKind;
  readonly brain: string;
  readonly provider: string;
  readonly brainTier: SupplyCodingTier;
  readonly estimatedCostUsd: number;
  readonly tradeoffs: readonly string[];
}

export type SupplyIssueDecision =
  | {
      readonly status: 'issued';
      readonly receipt: SupplyReceipt;
      readonly requisition: SupplyRequisition;
    }
  | {
      readonly status: 'downgrade-suggested';
      readonly reason: string;
      readonly requestedCostUsd: number;
      readonly budgetCapUsd: number;
      readonly suggestion: SupplyDowngradeSuggestion;
      readonly receipt: null;
    }
  | {
      readonly status: 'refused';
      readonly reason: string;
      readonly missing: readonly string[];
      readonly receipt: null;
    };

export interface IssueSupplyOptions {
  readonly history?: readonly SupplyLedgerRow[];
  readonly issuedAt?: string;
  readonly receiptId?: string;
}

const round4 = (n: number): number => Math.round(n * 10_000) / 10_000;

function tierRank(tier: SupplyCodingTier, order: readonly SupplyCodingTier[]): number {
  const idx = order.indexOf(tier);
  return idx >= 0 ? idx : order.length;
}

function bodyMatchesRequisition(body: BodyContract, req: SupplyRequisition): boolean {
  if (!req.body.kinds.includes(body.id)) return false;
  if (body.maxCpu < req.body.resources.cpu) return false;
  if (body.maxMemoryMb < req.body.resources.memoryMb) return false;
  if (body.maxDiskMb < req.body.resources.diskMb) return false;
  if (req.body.workspace.repoRequired && !body.supportsRepo) return false;
  if (req.body.workspace.worktreeRequired && !body.supportsWorktree) return false;
  if (req.body.capabilities.network && !body.supportsNetwork) return false;
  if (req.body.capabilities.gpu && !body.supportsGpu) return false;
  if (req.body.capabilities.isolatedUniverse && !body.supportsIsolatedUniverse) return false;
  if (req.schedule.interruptible && !body.spotInterruptible) return false;
  return true;
}

function brainMatchesRequisition(
  brain: BrainContract,
  req: SupplyRequisition,
  tierOrder: readonly SupplyCodingTier[],
  allowLowerTier: boolean,
): boolean {
  const forbidSet = new Set(req.brain.forbid.map((item) => item.trim().toLowerCase()));
  if (forbidSet.has(brain.id.toLowerCase()) || forbidSet.has(brain.provider.toLowerCase())) {
    return false;
  }
  if (req.brain.capabilities.toolCalling && !brain.toolCalling) return false;
  if (!allowLowerTier) {
    if (req.brain.capabilities.longContext && !brain.longContext) return false;
    if (tierRank(brain.tier, tierOrder) < tierRank(req.brain.capabilities.codingTier, tierOrder)) {
      return false;
    }
  }
  return true;
}

function estimatePairCostUsd(
  body: BodyContract,
  brain: BrainContract,
  calls: number,
  tokens: number,
  durationMin: number,
  concurrency: number,
): number {
  const bodyCost = body.costUsdPerMin * durationMin * concurrency;
  const brainCost = (brain.costPerCallUsd * calls + brain.costPer1kTokensUsd * (tokens / 1000)) * concurrency;
  return round4(bodyCost + brainCost);
}

/** Match a supply requisition against supply-contracts.yaml and ledger variance history. */
export function issueSupplyReceipt(
  rawInput: string | Record<string, unknown> | SupplyRequisition,
  contracts: SupplyContracts,
  options: IssueSupplyOptions = {},
): SupplyIssueDecision {
  const validated = parseSupplyRequisition(rawInput as string | Record<string, unknown>);
  if (!validated.ok) {
    return {
      status: 'refused',
      reason: validated.refusal,
      missing: validated.missing,
      receipt: null,
    };
  }
  const req = validated.value;
  const workContract = contracts.workKinds[req.workKind];
  const cal = computeVarianceCalibration(options.history ?? [], req.workKind, contracts);
  const adjustedCalls = Math.max(1, Math.ceil(req.brain.estimatedCalls * cal.callFactor));
  const adjustedTokens = Math.max(1, Math.ceil(req.brain.estimatedTokens * cal.tokenFactor));

  const bodyOrder = new Map<SupplyBodyKind, number>();
  req.body.kinds.forEach((k, i) => bodyOrder.set(k, i));
  workContract.preferredBodies.forEach((k, i) => {
    if (!bodyOrder.has(k)) bodyOrder.set(k, req.body.kinds.length + i);
  });

  const matchingBodies = Object.values(contracts.bodies)
    .filter((b) => bodyMatchesRequisition(b, req))
    .sort((a, b) => {
      const rankDiff = workContract.preferredBodies.indexOf(a.id) - workContract.preferredBodies.indexOf(b.id);
      if (workContract.preferredBodies.includes(a.id) && workContract.preferredBodies.includes(b.id)) {
        return rankDiff;
      }
      if (workContract.preferredBodies.includes(a.id)) return -1;
      if (workContract.preferredBodies.includes(b.id)) return 1;
      return (bodyOrder.get(a.id) ?? 99) - (bodyOrder.get(b.id) ?? 99);
    });

  if (matchingBodies.length === 0) {
    return {
      status: 'refused',
      reason: `refused supply requisition ${req.requisitionId}: no body matches resources/capabilities (${req.body.kinds.join(', ')})`,
      missing: [],
      receipt: null,
    };
  }

  const exactBrains = contracts.brains
    .filter((br) => brainMatchesRequisition(br, req, contracts.tierOrder, false))
    .sort((a, b) => tierRank(a.tier, contracts.tierOrder) - tierRank(b.tier, contracts.tierOrder));

  if (exactBrains.length === 0) {
    return {
      status: 'refused',
      reason: `refused supply requisition ${req.requisitionId}: no brain satisfies requested tier=${req.brain.capabilities.codingTier} and forbid list`,
      missing: [],
      receipt: null,
    };
  }

  interface CandidatePair {
    readonly body: BodyContract;
    readonly brain: BrainContract;
    readonly estimatedCostUsd: number;
  }

  const exactPairs: CandidatePair[] = [];
  for (const body of matchingBodies) {
    for (const brain of exactBrains) {
      exactPairs.push({
        body,
        brain,
        estimatedCostUsd: estimatePairCostUsd(
          body,
          brain,
          adjustedCalls,
          adjustedTokens,
          req.schedule.maxDurationMin,
          req.concurrency,
        ),
      });
    }
  }

  const affordableExact = exactPairs.find((p) => p.estimatedCostUsd <= req.brain.budgetCapUsd);
  const issuedAt = options.issuedAt ?? new Date().toISOString();
  if (affordableExact) {
    return {
      status: 'issued',
      requisition: req,
      receipt: {
        receiptId: options.receiptId ?? `rcpt_${req.requisitionId}`,
        requisitionId: req.requisitionId,
        goalId: req.goalId,
        workKind: req.workKind,
        body: affordableExact.body.id,
        brain: affordableExact.brain.id,
        provider: affordableExact.brain.provider,
        brainTier: affordableExact.brain.tier,
        estimatedCalls: adjustedCalls,
        estimatedTokens: adjustedTokens,
        estimatedCostUsd: affordableExact.estimatedCostUsd,
        calibrationFactor: cal.tokenFactor,
        issuedAt,
        contractVersion: contracts.contractVersion,
      },
    };
  }

  const cheapestExact = [...exactPairs].sort((a, b) => a.estimatedCostUsd - b.estimatedCostUsd)[0]!;
  const relaxedBrains = contracts.brains
    .filter((br) => brainMatchesRequisition(br, req, contracts.tierOrder, true))
    .sort((a, b) => a.costPer1kTokensUsd - b.costPer1kTokensUsd);
  const cheaperBodies = [...matchingBodies].sort((a, b) => a.costUsdPerMin - b.costUsdPerMin);

  const downgradeCandidates: CandidatePair[] = [];
  for (const body of cheaperBodies) {
    for (const brain of relaxedBrains) {
      downgradeCandidates.push({
        body,
        brain,
        estimatedCostUsd: estimatePairCostUsd(
          body,
          brain,
          adjustedCalls,
          adjustedTokens,
          req.schedule.maxDurationMin,
          req.concurrency,
        ),
      });
    }
  }
  const affordableDowngrade = downgradeCandidates
    .sort((a, b) => a.estimatedCostUsd - b.estimatedCostUsd)
    .find((p) => p.estimatedCostUsd <= req.brain.budgetCapUsd);

  if (affordableDowngrade) {
    const tradeoffs: string[] = [];
    if (affordableDowngrade.brain.tier !== req.brain.capabilities.codingTier) {
      tradeoffs.push(`brain.codingTier ${req.brain.capabilities.codingTier} -> ${affordableDowngrade.brain.tier}`);
    }
    if (req.brain.capabilities.longContext && !affordableDowngrade.brain.longContext) {
      tradeoffs.push('brain.longContext true -> false');
    }
    if (affordableDowngrade.body.id !== matchingBodies[0]!.id) {
      tradeoffs.push(`body ${matchingBodies[0]!.id} -> ${affordableDowngrade.body.id}`);
    }
    if (tradeoffs.length === 0) {
      tradeoffs.push(`cheaper pair ${affordableDowngrade.body.id}+${affordableDowngrade.brain.id}`);
    }
    return {
      status: 'downgrade-suggested',
      reason: `budget $${req.brain.budgetCapUsd} exceeded by requested estimate $${cheapestExact.estimatedCostUsd}; suggest downgrade (${tradeoffs.join(', ')}) at $${affordableDowngrade.estimatedCostUsd}`,
      requestedCostUsd: cheapestExact.estimatedCostUsd,
      budgetCapUsd: req.brain.budgetCapUsd,
      suggestion: {
        body: affordableDowngrade.body.id,
        brain: affordableDowngrade.brain.id,
        provider: affordableDowngrade.brain.provider,
        brainTier: affordableDowngrade.brain.tier,
        estimatedCostUsd: affordableDowngrade.estimatedCostUsd,
        tradeoffs,
      },
      receipt: null,
    };
  }

  return {
    status: 'refused',
    reason: `refused supply requisition ${req.requisitionId}: budgetCapUsd $${req.brain.budgetCapUsd} below minimum feasible pair cost $${cheapestExact.estimatedCostUsd}`,
    missing: [],
    receipt: null,
  };
}
