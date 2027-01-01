// ONE-RUN-WAITS-HERE — a program that answers once waits for its own helpers inside that answer.
//
// S: an implementing body is one run: when its answer ends, the process ends. C: the goal loop tells every model to close its turn with
//    update_goal(waiting) because «the finished helper opens the next turn». A body has no next turn. On 2026-12-30 44 of the 171 empty answers
//    read on 30 servers ended with «I have started an independent investigation»: the helper died with its parent, nothing was written, and the
//    fleet read «no diff». Q: who waits, then? A: the loop does. It stays until a helper is done, hands its result to the model and goes on.
// Observation: `goal.loop · waited-in-place`. Decision: the registry's own list of live helpers. Recovery: no helper is alive → the model is told so.
import type { LLMMessage } from '../llm/types.js';
import { globalAgentRegistry, type AgentRegistry } from './registry.js';
import { globalTaskNotificationQueue, renderTaskNotificationsXml, type TaskNotificationQueue } from './task-notification.js';

export interface OneRunHelpers {
  /** Results that are there already: the loop reads them in front of each round. */ readonly drainIterationMessages: () => readonly LLMMessage[];
  /** Resolves with the results once a helper is done; empty when none of this session is alive. */
  readonly awaitHelpers: (signal: AbortSignal) => Promise<readonly LLMMessage[]>;
}

export function oneRunHelpers(sessionId: string, registry: AgentRegistry = globalAgentRegistry, queue: TaskNotificationQueue = globalTaskNotificationQueue): OneRunHelpers {
  const drain = (): readonly LLMMessage[] => {
    const xml = renderTaskNotificationsXml(queue.drainForParentSessionOrUnscoped(sessionId));
    return xml ? [{ role: 'user', content: xml }] : [];
  };
  const alive = (): boolean => registry.list().some(t => t.background === true && (t.state === 'pending' || t.state === 'running')
    && (t.parentSessionId === undefined || t.parentSessionId === sessionId));
  return {
    drainIterationMessages: drain,
    awaitHelpers: async signal => {
      for (;;) {
        const arrived = drain();
        if (arrived.length || !alive() || signal.aborted) return arrived;
        await new Promise<void>(done => {
          const end = (): void => { watch.dispose(); signal.removeEventListener('abort', end); done(); };
          const watch = registry.onTaskDone(end);
          signal.addEventListener('abort', end, { once: true });
        });
      }
    },
  };
}
