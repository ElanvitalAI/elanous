// SIM-WORLD supervisors · AGENT-INBOX-DELEGATE (0.4.4 P1 · OP)
// Proves RFC v2 §14 subagent delegation from AGENT-INBOX-SCHEDULER classification results:
// 3 classified items (2 delegable kinds within cost cap + 1 over cost cap) -> 2 delegated, 1 refused,
// 2 results returned to inbox at '결과' priority, plus failure path restoring original item to inbox.
import {
  createInboxDelegateQueue,
  createInboxDelegator,
  INBOX_PRIORITY_RANK,
  type ClassifiedInboxItem,
  type DelegationBudget,
} from '../../../inbox-scheduler/delegate.js';
import type { SubagentCallable } from '../../../task-orchestrator/surfaces/subagent.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });

async function sceneAgentInboxDelegate(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const seed = ctx.seed;
  const nowBase = Date.parse('2026-12-01T09:00:00Z') + seed * 1000;
  let tick = 0;
  const clock = () => nowBase + ++tick * 10;

  const budget: DelegationBudget = {
    maxItemCostUsd: 0.2, // 출처: 내부 문서 `WORKER-UNIFY` §14 (sim per-item cap fixture)
    maxTotalCostUsd: 0.6, // 출처: 내부 문서 `WORKER-UNIFY` §14 (sim total budget fixture)
    maxConcurrent: 4, // 출처: 내부 문서 `WORKER-UNIFY` §14 (sim concurrency cap fixture)
  };

  const queue = createInboxDelegateQueue();
  queue.enqueue({
    id: `urgent-anchor-s${seed}`,
    text: 'urgent operator check',
    priority: 'urgent',
    enqueuedAt: clock(),
    hierarchy: { authority: 'op', relation: 'parent', sender: 'OP', control: true },
    characteristics: { kind: 'control', independent: false, estimatedCostUsd: 0, risk: 'high' },
  });
  queue.enqueue({
    id: `mail-anchor-s${seed}`,
    text: 'routine peer status',
    priority: 'mail',
    enqueuedAt: clock(),
    hierarchy: { authority: 'peer', relation: 'peer', sender: 'PEER-1' },
    characteristics: { kind: 'dependent-work', independent: false, estimatedCostUsd: 0.05, risk: 'low' },
  });

  let taskSeq = 0;
  const happyCallable: SubagentCallable = async ({ definitionName, prompt }) => {
    taskSeq += 1;
    const address = `sim-subagent-s${seed}-${taskSeq}`;
    return {
      address,
      done: Promise.resolve({
        status: 'completed',
        output: `resolved(${definitionName}): ${prompt.split('\n')[0]}`,
        costUsd: 0.07,
        durationMs: 15 + seed,
      }),
    };
  };

  const delegator = createInboxDelegator({ callable: happyCallable, sink: queue, budget, now: clock });
  const classified: ClassifiedInboxItem[] = [
    {
      id: `item-delegable-1-s${seed}`,
      text: `check dependency graph seed=${seed}`,
      priority: 'mail',
      enqueuedAt: clock(),
      hierarchy: { authority: 'peer', relation: 'peer', sender: 'PEER-A' },
      characteristics: { kind: 'independent-query', independent: true, estimatedCostUsd: 0.08, risk: 'low' },
    },
    {
      id: `item-delegable-2-s${seed}`,
      text: `summarize release notes seed=${seed}`,
      priority: 'mail',
      enqueuedAt: clock(),
      hierarchy: { authority: 'coordinator', relation: 'peer', sender: 'TC' },
      characteristics: { kind: 'summary', independent: true, estimatedCostUsd: 0.11, risk: 'low' },
    },
    {
      id: `item-over-budget-s${seed}`,
      text: `deep exhaustive multi-repo audit seed=${seed}`,
      priority: 'mail',
      enqueuedAt: clock(),
      hierarchy: { authority: 'peer', relation: 'peer', sender: 'PEER-B' },
      characteristics: { kind: 'research', independent: true, estimatedCostUsd: 0.45, risk: 'medium' },
    },
  ];

  const receipt = await delegator.processBatch(classified).waitAll();
  if (receipt.delegatedCount !== 2) return fail('delegated-count', `expected 2 delegated, got ${receipt.delegatedCount}`);
  if (receipt.refusedCount !== 1) return fail('refused-count', `expected 1 refused, got ${receipt.refusedCount}`);
  const overDecision = receipt.decisions.find((d) => d.itemId === `item-over-budget-s${seed}`)?.decision;
  if (!overDecision || overDecision.delegate || overDecision.refuseCode !== 'cost-cap-exceeded') {
    return fail('over-budget-refuse-code', `expected cost-cap-exceeded, got ${JSON.stringify(overDecision)}`);
  }
  if (receipt.returnedResultCount !== 2) return fail('returned-result-count', `expected 2 results, got ${receipt.returnedResultCount}`);
  if (!queue.results.every((r) => r.priority === 'result' && r.priorityLabel === '결과')) {
    return fail('result-priority-label', 'all returned delegation results must carry priority=result (결과)');
  }

  const orderedPriorities = queue.ordered().map((entry) => entry.priority);
  if (orderedPriorities.join(',') !== 'urgent,result,result,mail') {
    return fail('inbox-priority-order', `expected urgent,result,result,mail got ${orderedPriorities.join(',')}`);
  }
  if (!(INBOX_PRIORITY_RANK.urgent < INBOX_PRIORITY_RANK.result && INBOX_PRIORITY_RANK.result < INBOX_PRIORITY_RANK.mail)) {
    return fail('priority-rank-invariant', 'result rank must sit between urgent and mail');
  }

  // Failure path: subagent returns failed status -> original item is restored to inbox with failure record.
  const failQueue = createInboxDelegateQueue();
  const failingCallable: SubagentCallable = async () => ({
    address: `sim-subagent-fail-s${seed}`,
    done: Promise.resolve({
      status: 'failed',
      output: `injected failure seed=${seed}`,
      durationMs: 9,
    }),
  });
  const failDelegator = createInboxDelegator({ callable: failingCallable, sink: failQueue, budget, now: clock });
  const failItem: ClassifiedInboxItem = {
    id: `item-fail-path-s${seed}`,
    text: `verify flaky endpoint seed=${seed}`,
    priority: 'fast',
    enqueuedAt: clock(),
    hierarchy: { authority: 'coordinator', relation: 'peer', sender: 'QA' },
    characteristics: { kind: 'verification', independent: true, estimatedCostUsd: 0.05, risk: 'low' },
  };
  const failReceipt = await failDelegator.processBatch([failItem]).waitAll();
  if (failReceipt.delegatedCount !== 1 || failReceipt.restoredCount !== 1 || failQueue.restored.length !== 1) {
    return fail('failure-restore', `expected 1 restored item on failure, got ${JSON.stringify(failReceipt)}`);
  }
  if (failQueue.restored[0]!.id !== failItem.id || failQueue.failures[0]!.restoredPriority !== 'fast') {
    return fail('failure-restore-identity', 'restored item lost original id or priority');
  }

  ctx.recorder.event('sup:agent-inbox-delegate', {
    seed,
    engine: ctx.engine,
    delegated: receipt.delegatedCount,
    refused: receipt.refusedCount,
    returnedResults: receipt.returnedResultCount,
    failureRestored: failReceipt.restoredCount,
  });
  return { ok: true };
}

export const simWorldScenarios: SimWorldScenario[] = [
  {
    id: 'AGENT-INBOX-DELEGATE',
    title: 'AGENT-INBOX-DELEGATE: 3 classified items (2 delegable within cost cap + 1 over cap) -> 2 delegated, 1 refused, 2 results returned at 결과 priority, plus failure restoration',
    run: sceneAgentInboxDelegate,
  },
];
