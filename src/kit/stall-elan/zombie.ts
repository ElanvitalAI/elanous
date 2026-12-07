import type { Fact } from '../../fed-state/ledger.js';

// Shared detector and recovery ordering for a pane that reports work without progress.
const MINUTE = 60_000;

export const ZOMBIE_ACTIONS = ['probe-zombie', 'restart-hand', 'release-lease', 'quarantine-zombie', 'escalate-stall'] as const;
export type ZombieAction = typeof ZOMBIE_ACTIONS[number];

export function zombieSince(input: {
  now: number; workingSince?: number; unackedSince?: number; lastProgress?: number;
  withoutCellMin: number; unackedMin: number; claimed: boolean;
}): number | undefined {
  const { now, workingSince, unackedSince, lastProgress, withoutCellMin, unackedMin, claimed } = input;
  if (workingSince === undefined || lastProgress === undefined) return undefined;
  const since = (start: number, min: number): number => {
    const quietSince = Math.max(workingSince, start, lastProgress);
    return now - quietSince >= min * MINUTE ? quietSince : Infinity;
  };
  const onset = Math.min(
    claimed ? Infinity : since(workingSince, withoutCellMin),
    unackedSince === undefined ? Infinity : since(unackedSince, unackedMin),
  );
  return Number.isFinite(onset) ? onset : undefined;
}

export function zombieStep(input: {
  minutes: number; down: boolean; held: boolean; releaseMin: number;
  rungs: readonly ZombieAction[]; attempted(action: ZombieAction): boolean;
}): ZombieAction | undefined {
  return input.rungs.find(action => {
    if (input.attempted(action)) return false;
    if (action === 'probe-zombie' || action === 'restart-hand') {
      return !input.down && (!input.held || input.minutes < input.releaseMin);
    }
    if (action === 'release-lease') return input.held;
    return true;
  });
}

export function workProgress(facts: readonly Fact[]): Map<string, number> {
  const latest = new Map<string, number>();
  for (const fact of facts) {
    if (!fact.seat || (fact.type !== 'work' && fact.type !== 'turn')) continue;
    const at = Date.parse(fact.ts);
    const seat = fact.seat.toUpperCase();
    if (at > (latest.get(seat) ?? -Infinity)) latest.set(seat, at);
  }
  return latest;
}
