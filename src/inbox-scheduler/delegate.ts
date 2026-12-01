// AGENT-INBOX-DELEGATE (RFC v2 §14 · 내부 문서 `WORKER-UNIFY` §14):
// Delegates eligible classified inbox items to subagents via SubagentCallable without interrupting
// the main turn, returns completed outputs to the inbox at 'result' ('결과') priority, and restores
// the original item with an explicit failure record whenever a subagent fails, throws, or cancels.
import { dispatchAgentStop, type AgentStopResult } from '../agent/agent-stop-tool.js';
import type { AgentRegistry } from '../agent/registry.js';
import type { SubagentCallable } from '../task-orchestrator/surfaces/subagent.js';
import type { createNextTuiQueue } from '../tui/core/queue.js';

export type InboxPriority = 'human' | 'urgent' | 'approval' | 'fast' | 'result' | 'mail' | 'info';

export const INBOX_PRIORITY_LABELS: Readonly<Record<InboxPriority, string>> = {
  human: '사람',
  urgent: '긴급',
  approval: '승인',
  fast: '빠름',
  result: '결과',
  mail: '우편',
  info: '정보',
};

// Source: 내부 문서 `WORKER-UNIFY` §14 (priority order: human > urgent > approval > fast > result > mail > info)
export const INBOX_PRIORITY_RANK: Readonly<Record<InboxPriority, number>> = {
  human: 0,
  urgent: 1,
  approval: 2,
  fast: 3,
  result: 4,
  mail: 5,
  info: 6,
};

export const DELEGABLE_INBOX_KINDS = [
  'independent-query',
  'research',
  'verification',
  'summary',
] as const;

export type DelegableInboxKind = (typeof DELEGABLE_INBOX_KINDS)[number];

export type InboxItemKind =
  | DelegableInboxKind
  | 'control'
  | 'approval'
  | 'human-input'
  | 'dependent-work'
  | 'child-result';

export type InboxAuthority = 'owner' | 'op' | 'coordinator' | 'peer' | 'child';
export type InboxRelation = 'parent' | 'sibling' | 'child' | 'peer';
export type InboxRiskLevel = 'low' | 'medium' | 'high';

export interface InboxHierarchy {
  readonly authority: InboxAuthority;
  readonly relation: InboxRelation;
  readonly sender: string;
  readonly parentSessionId?: string;
  readonly control?: boolean;
}

export interface InboxCharacteristics {
  readonly kind: InboxItemKind;
  readonly independent: boolean;
  readonly estimatedCostUsd: number;
  readonly risk: InboxRiskLevel;
  readonly definitionName?: string;
  readonly model?: string;
  readonly providerName?: string;
}

export interface ClassifiedInboxItem {
  readonly id: string;
  readonly text: string;
  readonly priority: InboxPriority;
  readonly hierarchy: InboxHierarchy;
  readonly characteristics: InboxCharacteristics;
  readonly enqueuedAt: number;
  readonly correlationId?: string;
  readonly attempt?: number;
}

export interface DelegationBudget {
  readonly maxItemCostUsd: number;
  readonly maxTotalCostUsd: number;
  readonly maxConcurrent: number;
}

export type DelegationRefuseCode =
  | 'control-stays-on-main'
  | 'non-delegable-kind'
  | 'not-independent'
  | 'high-risk-stays-on-main'
  | 'invalid-cost'
  | 'cost-cap-exceeded'
  | 'total-budget-exceeded'
  | 'concurrency-cap-exceeded';

export type DelegationDecision =
  | {
      readonly delegate: true;
      readonly definitionName: string;
      readonly estimatedCostUsd: number;
      readonly reason: string;
    }
  | {
      readonly delegate: false;
      readonly refuseCode: DelegationRefuseCode;
      readonly reason: string;
    };

export interface DelegatedResultItem {
  readonly id: string;
  readonly parentItemId: string;
  readonly taskAddress: string;
  readonly priority: 'result';
  readonly priorityLabel: '결과';
  readonly source: 'subagent-delegate';
  readonly output: string;
  readonly costUsd: number;
  readonly durationMs: number;
  readonly enqueuedAt: number;
  readonly correlationId?: string;
  readonly hierarchy: InboxHierarchy;
}

export interface DelegationFailureRecord {
  readonly itemId: string;
  readonly address: string | null;
  readonly status: 'failed' | 'cancelled' | 'spawn-error';
  readonly reason: string;
  readonly restoredAt: number;
  readonly restoredPriority: InboxPriority;
}

export interface InboxDelegateSink {
  enqueueResult(item: DelegatedResultItem): void;
  restoreOriginal(item: ClassifiedInboxItem, failure: DelegationFailureRecord): void;
}

export interface DelegationEvalState {
  readonly spentUsd: number;
  readonly inFlight: number;
}

const DELEGABLE_KIND_SET: ReadonlySet<string> = new Set(DELEGABLE_INBOX_KINDS);
const DEFAULT_SUBAGENT_DEFINITION = 'general-purpose';

export function evaluateDelegation(
  item: ClassifiedInboxItem,
  budget: DelegationBudget,
  state: DelegationEvalState = { spentUsd: 0, inFlight: 0 },
): DelegationDecision {
  const { hierarchy, characteristics } = item;
  if (hierarchy.control === true || characteristics.kind === 'control') {
    return { delegate: false, refuseCode: 'control-stays-on-main', reason: 'control signal stays on main at safe point' };
  }
  if (!DELEGABLE_KIND_SET.has(characteristics.kind)) {
    return { delegate: false, refuseCode: 'non-delegable-kind', reason: `kind '${characteristics.kind}' is not delegable` };
  }
  if (characteristics.independent !== true) {
    return { delegate: false, refuseCode: 'not-independent', reason: 'dependent or ambiguous item stays on main' };
  }
  if (characteristics.risk === 'high') {
    return { delegate: false, refuseCode: 'high-risk-stays-on-main', reason: 'high-risk item stays on main' };
  }
  const cost = characteristics.estimatedCostUsd;
  if (!Number.isFinite(cost) || cost < 0) {
    return { delegate: false, refuseCode: 'invalid-cost', reason: 'estimated cost must be a finite non-negative number' };
  }
  if (!Number.isFinite(budget.maxItemCostUsd) || cost > budget.maxItemCostUsd) {
    return {
      delegate: false,
      refuseCode: 'cost-cap-exceeded',
      reason: `estimated cost ${cost} exceeds per-item cap ${budget.maxItemCostUsd}`,
    };
  }
  if (!Number.isFinite(budget.maxTotalCostUsd) || state.spentUsd + cost > budget.maxTotalCostUsd) {
    return {
      delegate: false,
      refuseCode: 'total-budget-exceeded',
      reason: `projected spend ${state.spentUsd + cost} exceeds total budget ${budget.maxTotalCostUsd}`,
    };
  }
  if (!Number.isFinite(budget.maxConcurrent) || state.inFlight >= budget.maxConcurrent) {
    return {
      delegate: false,
      refuseCode: 'concurrency-cap-exceeded',
      reason: `in-flight count ${state.inFlight} reached concurrency cap ${budget.maxConcurrent}`,
    };
  }
  return {
    delegate: true,
    definitionName: characteristics.definitionName?.trim() || DEFAULT_SUBAGENT_DEFINITION,
    estimatedCostUsd: cost,
    reason: `independent ${characteristics.kind} within cost cap (${cost} <= ${budget.maxItemCostUsd})`,
  };
}

export interface InboxDelegatorDeps {
  readonly callable: SubagentCallable;
  readonly sink: InboxDelegateSink;
  readonly budget: DelegationBudget;
  readonly registry?: AgentRegistry;
  readonly stopAgent?: typeof dispatchAgentStop;
  readonly requester?: string;
  readonly now?: () => number;
}

export interface DelegationSubmitOutcome {
  readonly accepted: boolean;
  readonly itemId: string;
  readonly decision: DelegationDecision;
  readonly done?: Promise<DelegatedResultItem | DelegationFailureRecord>;
}

export interface DelegationBatchReceipt {
  readonly delegatedCount: number;
  readonly refusedCount: number;
  readonly returnedResultCount: number;
  readonly restoredCount: number;
  readonly spentUsd: number;
  readonly decisions: readonly { readonly itemId: string; readonly decision: DelegationDecision }[];
  readonly results: readonly DelegatedResultItem[];
  readonly failures: readonly DelegationFailureRecord[];
}

export interface InboxDelegatorSnapshot {
  readonly inFlight: number;
  readonly spentUsd: number;
  readonly delegatedCount: number;
  readonly refusedCount: number;
  readonly returnedResultCount: number;
  readonly restoredCount: number;
}

interface ActiveDelegation {
  readonly itemId: string;
  readonly controller: AbortController;
  address: string | null;
}

function buildDelegationPrompt(item: ClassifiedInboxItem): string {
  return [
    `[inbox-delegate item=${item.id} kind=${item.characteristics.kind} authority=${item.hierarchy.authority} sender=${item.hierarchy.sender}]`,
    item.text,
  ].join('\n');
}

export function createInboxDelegator(deps: InboxDelegatorDeps) {
  const now = deps.now ?? Date.now;
  const stopAgent = deps.stopAgent ?? dispatchAgentStop;
  const active = new Map<string, ActiveDelegation>();
  let reservedUsd = 0; // Source: 내부 문서 `WORKER-UNIFY` §14 (starts with zero spend)
  let delegatedCount = 0;
  let refusedCount = 0;
  let returnedResultCount = 0;
  let restoredCount = 0;
  let resultSeq = 0;

  const submit = (item: ClassifiedInboxItem): DelegationSubmitOutcome => {
    const decision = evaluateDelegation(item, deps.budget, {
      spentUsd: reservedUsd,
      inFlight: active.size,
    });
    if (!decision.delegate) {
      refusedCount += 1;
      return { accepted: false, itemId: item.id, decision };
    }

    delegatedCount += 1;
    reservedUsd += decision.estimatedCostUsd;
    const controller = new AbortController();
    const record: ActiveDelegation = { itemId: item.id, controller, address: null };
    active.set(item.id, record);

    const done = (async (): Promise<DelegatedResultItem | DelegationFailureRecord> => {
      try {
        const handle = await deps.callable({
          definitionName: decision.definitionName,
          prompt: buildDelegationPrompt(item),
          model: item.characteristics.model,
          providerName: item.characteristics.providerName,
          signal: controller.signal,
        });
        record.address = handle.address;
        const outcome = await handle.done;
        const actualCost = outcome.costUsd !== undefined && Number.isFinite(outcome.costUsd) && outcome.costUsd >= 0
          ? outcome.costUsd
          : decision.estimatedCostUsd;
        reservedUsd = Math.max(0, reservedUsd - decision.estimatedCostUsd + actualCost);

        if (outcome.status === 'completed' && !controller.signal.aborted) {
          resultSeq += 1;
          const resultItem: DelegatedResultItem = {
            id: `delegate-result-${resultSeq}-${item.id}`,
            parentItemId: item.id,
            taskAddress: handle.address,
            priority: 'result',
            priorityLabel: '결과',
            source: 'subagent-delegate',
            output: outcome.output,
            costUsd: actualCost,
            durationMs: outcome.durationMs,
            enqueuedAt: now(),
            ...(item.correlationId === undefined ? {} : { correlationId: item.correlationId }),
            hierarchy: { ...item.hierarchy, relation: 'child' },
          };
          returnedResultCount += 1;
          deps.sink.enqueueResult(resultItem);
          return resultItem;
        }

        const failure: DelegationFailureRecord = {
          itemId: item.id,
          address: handle.address,
          status: outcome.status === 'cancelled' || controller.signal.aborted ? 'cancelled' : 'failed',
          reason: outcome.output || `subagent ${outcome.status}`,
          restoredAt: now(),
          restoredPriority: item.priority,
        };
        restoredCount += 1;
        deps.sink.restoreOriginal(item, failure);
        return failure;
      } catch (err) {
        reservedUsd = Math.max(0, reservedUsd - decision.estimatedCostUsd);
        const failure: DelegationFailureRecord = {
          itemId: item.id,
          address: record.address,
          status: controller.signal.aborted ? 'cancelled' : 'spawn-error',
          reason: err instanceof Error ? err.message : String(err),
          restoredAt: now(),
          restoredPriority: item.priority,
        };
        restoredCount += 1;
        deps.sink.restoreOriginal(item, failure);
        return failure;
      } finally {
        active.delete(item.id);
      }
    })();

    return { accepted: true, itemId: item.id, decision, done };
  };

  const stop = async (itemId: string, reason?: string): Promise<{ aborted: boolean; stopResult?: AgentStopResult }> => {
    const entry = active.get(itemId);
    if (!entry) return { aborted: false };
    entry.controller.abort(reason ?? 'inbox-delegate-stop');
    if (entry.address && deps.registry) {
      const stopResult = await stopAgent(
        { taskId: entry.address, ...(reason ? { reason } : {}) },
        { registry: deps.registry, ...(deps.requester ? { requester: deps.requester } : {}) },
      );
      return { aborted: true, stopResult };
    }
    return { aborted: true };
  };

  const processBatch = (items: readonly ClassifiedInboxItem[]) => {
    const outcomes = items.map((item) => submit(item));
    const decisions = outcomes.map((o) => ({ itemId: o.itemId, decision: o.decision }));
    const delegated = outcomes.filter((o) => o.accepted);
    const refused = outcomes.filter((o) => !o.accepted);

    const waitAll = async (): Promise<DelegationBatchReceipt> => {
      const settled = await Promise.all(delegated.map((o) => o.done!));
      const results: DelegatedResultItem[] = [];
      const failures: DelegationFailureRecord[] = [];
      for (const entry of settled) {
        if ('source' in entry) results.push(entry);
        else failures.push(entry);
      }
      return {
        delegatedCount: delegated.length,
        refusedCount: refused.length,
        returnedResultCount: results.length,
        restoredCount: failures.length,
        spentUsd: reservedUsd,
        decisions,
        results,
        failures,
      };
    };

    return { delegated, refused, decisions, waitAll };
  };

  const snapshot = (): InboxDelegatorSnapshot => ({
    inFlight: active.size,
    spentUsd: reservedUsd,
    delegatedCount,
    refusedCount,
    returnedResultCount,
    restoredCount,
  });

  return { submit, stop, processBatch, snapshot };
}

export type QueuedInboxEntry =
  | { readonly kind: 'classified'; readonly seq: number; readonly priority: InboxPriority; readonly item: ClassifiedInboxItem }
  | { readonly kind: 'result'; readonly seq: number; readonly priority: 'result'; readonly item: DelegatedResultItem }
  | { readonly kind: 'restored'; readonly seq: number; readonly priority: InboxPriority; readonly item: ClassifiedInboxItem; readonly failure: DelegationFailureRecord };

export function createInboxDelegateQueue(): InboxDelegateSink & {
  enqueue(item: ClassifiedInboxItem): void;
  ordered(): readonly QueuedInboxEntry[];
  readonly results: readonly DelegatedResultItem[];
  readonly failures: readonly DelegationFailureRecord[];
  readonly restored: readonly ClassifiedInboxItem[];
} {
  let seq = 0;
  const entries: QueuedInboxEntry[] = [];
  const results: DelegatedResultItem[] = [];
  const failures: DelegationFailureRecord[] = [];
  const restored: ClassifiedInboxItem[] = [];

  return {
    enqueue(item: ClassifiedInboxItem): void {
      seq += 1;
      entries.push({ kind: 'classified', seq, priority: item.priority, item });
    },
    enqueueResult(item: DelegatedResultItem): void {
      seq += 1;
      results.push(item);
      entries.push({ kind: 'result', seq, priority: 'result', item });
    },
    restoreOriginal(item: ClassifiedInboxItem, failure: DelegationFailureRecord): void {
      seq += 1;
      failures.push(failure);
      restored.push(item);
      entries.push({ kind: 'restored', seq, priority: item.priority, item, failure });
    },
    ordered(): readonly QueuedInboxEntry[] {
      return [...entries].sort((a, b) => {
        const diff = INBOX_PRIORITY_RANK[a.priority] - INBOX_PRIORITY_RANK[b.priority];
        return diff !== 0 ? diff : a.seq - b.seq;
      });
    },
    get results() { return results; },
    get failures() { return failures; },
    get restored() { return restored; },
  };
}

export type NextTuiQueueLike = Pick<ReturnType<typeof createNextTuiQueue>, 'enqueueNotice'>;

export function createNextTuiQueueDelegateSink(queue: NextTuiQueueLike): InboxDelegateSink {
  return {
    enqueueResult(item: DelegatedResultItem): void {
      queue.enqueueNotice(
        `[${item.priorityLabel}] subagent(${item.taskAddress}) -> ${item.parentItemId}: ${item.output}`,
        'harness-child',
        { passive: true, occurredAt: item.enqueuedAt, mailKind: 'result' },
      );
    },
    restoreOriginal(item: ClassifiedInboxItem, failure: DelegationFailureRecord): void {
      queue.enqueueNotice(
        `[복귀:${INBOX_PRIORITY_LABELS[item.priority]}] subagent 실패(${failure.status}: ${failure.reason}) · 원 항목 ${item.id}: ${item.text}`,
        'seat-mail',
        { occurredAt: failure.restoredAt, urgent: item.priority === 'urgent', mailKind: item.characteristics.kind },
      );
    },
  };
}
