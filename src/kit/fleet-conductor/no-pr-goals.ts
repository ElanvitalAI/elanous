// NO-PR-GOALS-STAY-HOME (12-23 15:30Z: 3 of 13 subagent runs and 9 missions had the order «run this check once, edit nothing». No pull request
// can come of it, the check exists only at HQ, and each run was counted as a failure of the body). The pack says `delegate: never`, so
// a new one is no longer handed to the fleet. This file is for the rows that were handed over before.
// COMPAT(no-pr-goals) · 도입: NO-PR-GOALS-STAY-HOME · 제거: 이 이름의 행이 지휘자 원장에서 모두 사라졌을 때.
import type { GoalRow } from './graph-nodes.js';

export const givesNoPr = (goal: string): boolean => goal.startsWith('ELAN-ELAN-SCALE-CAPSULE-TASK-');

/** Closes the ones that wait. A run that is out ends first and is closed at the next read. */
export function retireNoPrGoals(goals: Record<string, GoalRow>): string[] {
  const ended = Object.values(goals).filter(g => givesNoPr(g.id) && !['placed', 'done', 'failed'].includes(g.status));
  for (const g of ended) { g.status = 'failed'; g.why = 'no pull request can come of this goal: its check runs at HQ'; }
  return ended.map(g => g.id);
}
