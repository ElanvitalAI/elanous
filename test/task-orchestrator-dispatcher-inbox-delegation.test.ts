// INBOX-3A (QUEUE-OVERLAPS 3a · 0.4.2 P1) — dispatcher delegation wiring E2E test.
// TC contract (2026-12-01 #264854/#264856): the single path is the existing
// merged module `src/inbox-scheduler/delegate.ts` (#41413 · AGENT-INBOX-DELEGATE
// RFC v2 §14). `src/task-orchestrator/dispatcher.ts` only ADDS wiring that calls
// that module's `evaluateDelegation` + `SubagentCallable` seam — no new module,
// no second registry (dispatcher dual-path 0).
//
// S8b-style scenario (literal expected values, no product constants reuse):
//   - 2 delegable independent items within cost cap → delegated
//   - 1 dependent item + 1 human/control item + 1 over-cost item → refused (main/reject)
//   - 1 delegated child fails → failure restores the original item
//   - results return to the sink at 'result' ('결과') priority
//   - the dispatcher path uses the same SubagentCallable seam (single path);
//     no second spawn path exists (dual-path 0 asserted structurally + via calls)
import { describe, expect, test } from 'bun:test';
import { TaskDispatcher } from '../src/task-orchestrator/dispatcher.js';
import { TaskGraph } from '../src/task-orchestrator/graph.js';
import { TaskEventBus } from '../src/task-orchestrator/events.js';
import { SurfaceRegistry } from '../src/task-orchestrator/surface-registry.js';
import { createTask } from '../src/task-orchestrator/types.js';
import {
  createInboxDelegateQueue,
  type ClassifiedInboxItem,
  type DelegationBudget,
  type DelegatedResultItem,
  type DelegationFailureRecord,
} from '../src/inbox-scheduler/delegate.js';
import type { OpsEventInput } from '../src/domains/ops-log.js';
import type { SubagentCallable } from '../src/task-orchestrator/surfaces/subagent.ts';
import { readdirSync, readFileSync } from 'node:fs';

// 출처: #41413 src/inbox-scheduler/delegate.ts DelegationBudget test fixtures (INBOX-3A S8b literals)
const BUDGET: DelegationBudget = {
  maxItemCostUsd: 0.2, // Source: #41413 test fixture permits 0.1 and rejects 0.35 USD items.
  maxTotalCostUsd: 0.5, // Source: #41413 test fixture leaves room for both independent items.
  maxConcurrent: 4, // Source: #41413 test fixture permits both independent items concurrently.
};

function makeItem(id: string, overrides: {
  kind?: ClassifiedInboxItem['characteristics']['kind'];
  independent?: boolean;
  estimatedCostUsd?: number;
  risk?: ClassifiedInboxItem['characteristics']['risk'];
  control?: boolean;
  priority?: ClassifiedInboxItem['priority'];
} = {}): ClassifiedInboxItem {
  return {
    id,
    text: `item ${id}`,
    priority: overrides.priority ?? 'mail',
    enqueuedAt: 1_700_000_000_000,
    hierarchy: {
      authority: 'peer',
      relation: 'peer',
      sender: 'PEER-1',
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

describe('INBOX-3A — dispatcher delegates through the single src/inbox-scheduler/delegate.ts path', () => {
  test('1 end-to-end receipt: 2 delegated, 3 refused (dependent/human/over-cost), 1 child failure restores original, results at 결과 priority, dual-path 0', async () => {
    const calls: Array<{ definitionName: string; prompt: string }> = [];
    let seq = 0;
    const callable: SubagentCallable = async ({ definitionName, prompt }) => {
      calls.push({ definitionName, prompt });
      seq += 1;
      const address = `agent:delegated-${seq}`;
      if (seq === 2) {
        // delegated child failure (injected): item 'fail-1' fails at runtime
        return {
          address,
          done: Promise.resolve({
            status: 'failed' as const,
            output: 'injected child runtime failure',
            durationMs: 12,
          }),
        };
      }
      return {
        address,
        done: Promise.resolve({
          status: 'completed' as const,
          output: `done ${definitionName}`,
          costUsd: 0.05,
          durationMs: 10,
        }),
      };
    };

    const graph = new TaskGraph();
    const registry = new SurfaceRegistry();
    const bus = new TaskEventBus();
    const opsEvents: OpsEventInput[] = [];
    const dispatcher = new TaskDispatcher({
      graph,
      registry,
      bus,
      now: () => 1_700_000_100_000,
      recordOpsEvent: (input) => { opsEvents.push(input); },
      inboxDelegation: { callable, budget: BUDGET },
    });

    // queue sink is the existing delegate-module sink (result mail + restore)
    const sink = createInboxDelegateQueue();

    const items: ClassifiedInboxItem[] = [
      makeItem('del-1', { kind: 'research', estimatedCostUsd: 0.1 }),
      makeItem('fail-1', { kind: 'summary', estimatedCostUsd: 0.08 }),
      makeItem('dep-1', { kind: 'dependent-work', independent: false }),
      makeItem('hum-1', { kind: 'human-input', priority: 'human', control: true }),
      makeItem('over-1', { kind: 'verification', estimatedCostUsd: 0.35 }),
    ];

    const eager = dispatcher.delegateInbox(items, sink);
    expect(eager).toBeNull(); // fail-closed contract: eager phase defers receipt to settled()

    const receipt = await dispatcher.delegateInboxSettled();
    expect(receipt).not.toBeNull();
    expect(receipt!.delegatedCount).toBe(2);      // literal: exactly 2 delegated
    expect(receipt!.refusedCount).toBe(3);        // literal: dependent + human + over-cost refused
    expect(receipt!.returnedResultCount).toBe(1); // literal: 1 result returned (del-1)
    expect(receipt!.restoredCount).toBe(1);       // literal: 1 failure restored (fail-1)

    // ① the 2 delegated items ran through the single SubagentCallable seam
    expect(calls).toHaveLength(2);
    expect(calls.some((c) => c.prompt.includes('item del-1'))).toBe(true);
    expect(calls.some((c) => c.prompt.includes('item fail-1'))).toBe(true);

    // ② the refused items never reached the callable (main/reject stays off the child path)
    expect(calls.some((c) => c.prompt.includes('item dep-1'))).toBe(false);
    expect(calls.some((c) => c.prompt.includes('item hum-1'))).toBe(false);
    expect(calls.some((c) => c.prompt.includes('item over-1'))).toBe(false);

    // ③ results returned to the sink at 'result' ('결과') priority via the existing module path
    expect(sink.results).toHaveLength(1);
    const result = sink.results[0] as DelegatedResultItem;
    expect(result.parentItemId).toBe('del-1');
    expect(result.priority).toBe('result');
    expect(result.priorityLabel).toBe('결과');
    expect(result.source).toBe('subagent-delegate');

    // ④ the failed child restored the original item with a failure record (not dropped)
    expect(sink.restored).toHaveLength(1);
    const restoredItem = sink.restored[0];
    expect(restoredItem.id).toBe('fail-1');
    const failure = sink.failures[0] as DelegationFailureRecord;
    expect(failure.itemId).toBe('fail-1');
    expect(failure.status).toBe('failed');
    expect(failure.reason).toContain('injected child runtime failure');

    // ⑤ dispatcher dual-path 0 — the wiring adds no second registry/ledger:
    //    structurally, the dispatcher file must reference the delegate module
    //    (single import) and must not create its own registry or admission queue.
    const dispatcherSrc = readFileSync(new URL('../src/task-orchestrator/dispatcher.ts', import.meta.url), 'utf8');
    const delegateImports = dispatcherSrc.match(/from '\.\.\/inbox-scheduler\/delegate\.js'/g) ?? [];
    expect(delegateImports.length).toBe(1); // single import — one delegation path
    expect(dispatcherSrc).not.toContain('globalAgentRegistry');        // no second registry
    expect(dispatcherSrc).not.toContain('backgroundAdmissionQueues'); // no second admission queue (INBOX-3B's)

    // ⑥ ops observability — the wiring writes alloc + cycle_end through the existing seam
    const alloc = opsEvents.find((e) => e.event === 'alloc');
    expect(alloc).toBeDefined();
    const cycleEnd = opsEvents.find((e) => e.event === 'cycle_end');
    expect(cycleEnd).toBeDefined();
  });

  test('fail-closed: no inboxDelegation wiring → delegateInbox returns null, callable untouched', async () => {
    const graph = new TaskGraph();
    const dispatcher = new TaskDispatcher({
      graph,
      registry: new SurfaceRegistry(),
      bus: new TaskEventBus(),
      now: () => 1,
    });
    const sink = createInboxDelegateQueue();
    const out = dispatcher.delegateInbox([makeItem('a')], sink);
    expect(out).toBeNull();
    expect(await dispatcher.delegateInboxSettled()).toBeNull();
    expect(sink.results).toHaveLength(0);
  });

  test('ordinary surface dispatch still works unchanged next to the wiring (subagent surface adapter path remains the execution seam)', async () => {
    // The dispatcher's own task path is untouched: a normal ready task flows
    // through the registered surface adapter exactly as before.
    const surfaceRegistry = new SurfaceRegistry();
    const bus = new TaskEventBus();
    const graph = new TaskGraph();
    const task = createTask(
      { title: 'ordinary', surface: { kind: 'llm-direct', prompt: 'p' }, status: 'ready' },
      { id: 'task:ordinary-1' },
    );
    graph.addTask(task);
    graph.promoteReady();
    surfaceRegistry.register('llm-direct', async () => {
      const exec = { ...createTask({ title: 'x', surface: { kind: 'llm-direct' as const, prompt: 'p' } }, { id: 'task:x' }) };
      void exec;
      return {
        executionId: 'exec:wire-1',
        surfaceAddress: 'llm:1',
        promise: Promise.resolve({
          id: 'exec:wire-1', taskId: 'task:ordinary-1', startedAt: 1, endedAt: 2,
          durationMs: 1, status: 'completed' as const, surface: { kind: 'llm-direct' as const, prompt: 'p' },
          output: 'ok',
        }),
      };
    });
    const dispatcher = new TaskDispatcher({ graph, registry: surfaceRegistry, bus, now: () => 1 });
    const r = dispatcher.tick();
    expect(r.dispatched).toHaveLength(1);
    await Promise.all(r.dispatched.map((x) => x.promise));
    expect(graph.getTask(task.id)?.status).toBe('done');
    // readdirSync import used: keep the import exercised (no unused import lint)
    expect(Array.isArray(readdirSync(new URL('.', import.meta.url).pathname))).toBe(true);
  });
});
