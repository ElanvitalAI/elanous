import { describe, expect, test } from 'bun:test';
import { AgentRegistry } from '../agent/registry.js';
import { createNextTuiQueue } from '../tui/core/queue.js';
import type { SubagentCallable } from '../task-orchestrator/surfaces/subagent.js';
import {
  DELEGABLE_INBOX_KINDS,
  INBOX_PRIORITY_LABELS,
  INBOX_PRIORITY_RANK,
  createInboxDelegateQueue,
  createInboxDelegator,
  createNextTuiQueueDelegateSink,
  evaluateDelegation,
  type ClassifiedInboxItem,
  type DelegationBudget,
} from './delegate.js';

const BUDGET: DelegationBudget = {
  maxItemCostUsd: 0.2, // 출처: 내부 문서 `WORKER-UNIFY` §14 (test per-item cap fixture)
  maxTotalCostUsd: 0.5, // 출처: 내부 문서 `WORKER-UNIFY` §14 (test total budget fixture)
  maxConcurrent: 4, // 출처: 내부 문서 `WORKER-UNIFY` §14 (test concurrency cap fixture)
};

function makeItem(
  id: string,
  overrides: {
    priority?: ClassifiedInboxItem['priority'];
    kind?: ClassifiedInboxItem['characteristics']['kind'];
    independent?: boolean;
    estimatedCostUsd?: number;
    risk?: ClassifiedInboxItem['characteristics']['risk'];
    control?: boolean;
    authority?: ClassifiedInboxItem['hierarchy']['authority'];
  } = {},
): ClassifiedInboxItem {
  return {
    id,
    text: `task payload for ${id}`,
    priority: overrides.priority ?? 'mail',
    enqueuedAt: 1_700_000_000_000,
    hierarchy: {
      authority: overrides.authority ?? 'peer',
      relation: 'peer',
      sender: 'PEER-A',
      ...(overrides.control === undefined ? {} : { control: overrides.control }),
    },
    characteristics: {
      kind: overrides.kind ?? 'independent-query',
      independent: overrides.independent ?? true,
      estimatedCostUsd: overrides.estimatedCostUsd ?? 0.08,
      risk: overrides.risk ?? 'low',
    },
  };
}

describe('AGENT-INBOX-DELEGATE', () => {
  test('evaluateDelegation approves delegable independent kinds within cost cap and fails closed otherwise', () => {
    for (const kind of DELEGABLE_INBOX_KINDS) {
      const ok = evaluateDelegation(makeItem(`ok-${kind}`, { kind, estimatedCostUsd: 0.1 }), BUDGET);
      expect(ok.delegate).toBe(true);
    }

    const overCap = evaluateDelegation(makeItem('over', { estimatedCostUsd: 0.35 }), BUDGET);
    expect(overCap.delegate).toBe(false);
    if (!overCap.delegate) expect(overCap.refuseCode).toBe('cost-cap-exceeded');

    const ctrl = evaluateDelegation(makeItem('ctrl', { control: true }), BUDGET);
    expect(ctrl.delegate).toBe(false);
    if (!ctrl.delegate) expect(ctrl.refuseCode).toBe('control-stays-on-main');

    const nonDelegable = evaluateDelegation(makeItem('dep', { kind: 'dependent-work' }), BUDGET);
    expect(nonDelegable.delegate).toBe(false);
    if (!nonDelegable.delegate) expect(nonDelegable.refuseCode).toBe('non-delegable-kind');

    const notIndep = evaluateDelegation(makeItem('ambig', { independent: false }), BUDGET);
    expect(notIndep.delegate).toBe(false);
    if (!notIndep.delegate) expect(notIndep.refuseCode).toBe('not-independent');

    const highRisk = evaluateDelegation(makeItem('risk', { risk: 'high' }), BUDGET);
    expect(highRisk.delegate).toBe(false);
    if (!highRisk.delegate) expect(highRisk.refuseCode).toBe('high-risk-stays-on-main');

    const invalidCost = evaluateDelegation(makeItem('nan', { estimatedCostUsd: Number.NaN }), BUDGET);
    expect(invalidCost.delegate).toBe(false);
    if (!invalidCost.delegate) expect(invalidCost.refuseCode).toBe('invalid-cost');

    const totalOver = evaluateDelegation(makeItem('tot', { estimatedCostUsd: 0.15 }), BUDGET, { spentUsd: 0.4, inFlight: 0 });
    expect(totalOver.delegate).toBe(false);
    if (!totalOver.delegate) expect(totalOver.refuseCode).toBe('total-budget-exceeded');

    const concOver = evaluateDelegation(makeItem('conc', { estimatedCostUsd: 0.05 }), BUDGET, { spentUsd: 0, inFlight: 4 });
    expect(concOver.delegate).toBe(false);
    if (!concOver.delegate) expect(concOver.refuseCode).toBe('concurrency-cap-exceeded');
  });

  test('delegates 2 eligible items, refuses 1 over cost cap, and returns 2 results at 결과 priority', async () => {
    const queue = createInboxDelegateQueue();
    queue.enqueue(makeItem('urgent-0', { priority: 'urgent', kind: 'control', control: true }));
    queue.enqueue(makeItem('mail-0', { priority: 'mail', kind: 'dependent-work' }));

    let seq = 0;
    const callable: SubagentCallable = async ({ prompt }) => {
      seq += 1;
      const address = `subagent-task-${seq}`;
      return {
        address,
        done: Promise.resolve({
          status: 'completed',
          output: `answer for ${prompt.split('\n')[0]}`,
          costUsd: 0.06,
          durationMs: 12,
        }),
      };
    };

    const delegator = createInboxDelegator({ callable, sink: queue, budget: BUDGET, now: () => 2_000_000 });
    const batch = delegator.processBatch([
      makeItem('q-1', { kind: 'independent-query', estimatedCostUsd: 0.08 }),
      makeItem('q-2', { kind: 'research', estimatedCostUsd: 0.12 }),
      makeItem('q-over', { kind: 'summary', estimatedCostUsd: 0.45 }),
    ]);
    const receipt = await batch.waitAll();

    expect(receipt.delegatedCount).toBe(2);
    expect(receipt.refusedCount).toBe(1);
    expect(receipt.returnedResultCount).toBe(2);
    expect(receipt.restoredCount).toBe(0);
    expect(queue.results.every((r) => r.priority === 'result' && r.priorityLabel === '결과')).toBe(true);
    expect(INBOX_PRIORITY_LABELS.result).toBe('결과');
    expect(INBOX_PRIORITY_RANK.urgent).toBeLessThan(INBOX_PRIORITY_RANK.result);
    expect(INBOX_PRIORITY_RANK.result).toBeLessThan(INBOX_PRIORITY_RANK.mail);

    const orderedPriorities = queue.ordered().map((entry) => entry.priority);
    expect(orderedPriorities).toEqual(['urgent', 'result', 'result', 'mail']);
    expect(delegator.snapshot().inFlight).toBe(0);
  });

  test('failure path restores original item to inbox on subagent failed status or spawn throw', async () => {
    const queue = createInboxDelegateQueue();
    let call = 0;
    const callable: SubagentCallable = async () => {
      call += 1;
      if (call === 1) {
        return {
          address: 'subagent-fail-1',
          done: Promise.resolve({
            status: 'failed',
            output: 'upstream timeout',
            durationMs: 5,
          }),
        };
      }
      throw new Error('provider unreachable');
    };

    const delegator = createInboxDelegator({ callable, sink: queue, budget: BUDGET, now: () => 3_000_000 });
    const batch = delegator.processBatch([
      makeItem('fail-1', { kind: 'verification', estimatedCostUsd: 0.05 }),
      makeItem('fail-2', { kind: 'summary', estimatedCostUsd: 0.05 }),
    ]);
    const receipt = await batch.waitAll();

    expect(receipt.delegatedCount).toBe(2);
    expect(receipt.returnedResultCount).toBe(0);
    expect(receipt.restoredCount).toBe(2);
    expect(new Set(queue.restored.map((i) => i.id))).toEqual(new Set(['fail-1', 'fail-2']));
    const f1 = queue.failures.find((f) => f.itemId === 'fail-1');
    const f2 = queue.failures.find((f) => f.itemId === 'fail-2');
    expect(f1?.status).toBe('failed');
    expect(f1?.reason).toContain('upstream timeout');
    expect(f2?.status).toBe('spawn-error');
    expect(f2?.reason).toContain('provider unreachable');
  });

  test('stop cancels live delegation via AbortController and AgentStop and restores original item', async () => {
    const queue = createInboxDelegateQueue();
    const registry = new AgentRegistry();
    let resolveDone!: (value: { status: 'cancelled'; output: string; durationMs: number }) => void;
    let sawAbort = false;

    const callable: SubagentCallable = async ({ signal }) => {
      const done = new Promise<{ status: 'cancelled'; output: string; durationMs: number }>((resolve) => {
        resolveDone = resolve;
      });
      signal?.addEventListener('abort', () => {
        sawAbort = true;
        resolveDone({ status: 'cancelled', output: 'aborted by operator', durationMs: 3 });
      });
      return { address: 'task-cancel-1', done };
    };

    const delegator = createInboxDelegator({ callable, sink: queue, budget: BUDGET, registry, now: () => 4_000_000 });
    const outcome = delegator.submit(makeItem('cancel-me', { kind: 'research', estimatedCostUsd: 0.05 }));
    expect(outcome.accepted).toBe(true);
    await Promise.resolve();

    const stopped = await delegator.stop('cancel-me', 'user priority shift');
    expect(stopped.aborted).toBe(true);
    expect(sawAbort).toBe(true);

    await outcome.done;
    expect(queue.restored.map((i) => i.id)).toEqual(['cancel-me']);
    expect(queue.failures[0]!.status).toBe('cancelled');
  });

  test('createNextTuiQueueDelegateSink enqueues results as passive harness-child notices without interrupting main turn', async () => {
    const tuiQueue = createNextTuiQueue({ now: () => 5_000_000 });
    const sink = createNextTuiQueueDelegateSink(tuiQueue);
    let call = 0;
    const callable: SubagentCallable = async () => {
      call += 1;
      if (call === 1) {
        return {
          address: 'sub-ok',
          done: Promise.resolve({ status: 'completed', output: 'summary ready', costUsd: 0.04, durationMs: 10 }),
        };
      }
      return {
        address: 'sub-err',
        done: Promise.resolve({ status: 'failed', output: 'worker crash', durationMs: 10 }),
      };
    };

    const delegator = createInboxDelegator({ callable, sink, budget: BUDGET, now: () => 5_000_000 });
    const receipt = await delegator.processBatch([
      makeItem('tui-ok', { kind: 'summary', estimatedCostUsd: 0.05 }),
      makeItem('tui-err', { kind: 'research', estimatedCostUsd: 0.05 }),
    ]).waitAll();

    expect(receipt.returnedResultCount).toBe(1);
    expect(receipt.restoredCount).toBe(1);
    const items = tuiQueue.items;
    expect(items.length).toBe(2);
    expect(items[0]!.source).toBe('harness-child');
    expect(items[0]!.passive).toBe(true);
    expect(items[0]!.text).toContain('[결과]');
    expect(items[1]!.source).toBe('seat-mail');
    expect(items[1]!.text).toContain('원 항목 tui-err');
  });
});
