import type { ChecklistHistory } from '../release-loop/checklist.js';

/** Count transitions, not the current stock; future events are not observations yet. */
export function countGreenTransitions(history: readonly ChecklistHistory[], nowMs: number): number {
  return history.filter(row => {
    const at = Date.parse(row.at);
    return row.field === 'status' && row.from === 'yellow' && row.to === 'green'
      && Number.isFinite(at) && at >= nowMs - 60 * 60_000 && at <= nowMs;
  }).length;
}
