import { globalAgentRegistry } from '../../agent/registry.js';
import type { AgentTask } from '../../agent/types.js';

const LIVE = new Set<AgentTask['state']>(['pending', 'running']);

/** Does this task, or anything it started, still run? Read from the list of tasks each time. */
export function taskRuns(id: string): boolean {
  const all = globalAgentRegistry.list(), family = new Set([id]);
  for (let grown = true; grown;) {
    grown = false;
    for (const task of all) if (task.parentTaskId && family.has(task.parentTaskId) && !family.has(task.id)) { family.add(task.id); grown = true; }
  }
  return all.some((task) => family.has(task.id) && LIVE.has(task.state));
}

/** Ends this task and everything it started. */
export const stopTask = (id: string): void => { globalAgentRegistry.abortCascade(id); };
