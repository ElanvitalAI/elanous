import { TickBudgetExpired, tickRead, withTickBudget, type TickBudget } from '../tick-clock/index.js';

/** A bounded step after the last sign question. Steps are ordered by carry, then declaration order. */
export interface PostSignStep<T = unknown> {
  readonly name: string;
  readonly run: () => Promise<T> | T;
}

export interface PostSignRun {
  readonly values: ReadonlyMap<string, unknown>;
  readonly timings: Readonly<Record<string, { seconds: number; carried: boolean }>>;
  readonly carried: readonly string[];
}

/**
 * Share the remaining wall clock between post-sign steps while reserving the caller's report time.
 * A step that does not fit is carried by name; the next round receives it first. The callback is
 * deliberately per-step so tick-progress can expose the exact slow door without another search.
 */
export async function runPostSignSteps(
  steps: readonly PostSignStep[],
  clock: TickBudget,
  opts: {
    readonly carry?: readonly string[];
    readonly reserveMs?: number;
    readonly now?: () => number;
    readonly progress?: (name: string, seconds: number, carried: boolean) => void;
  } = {},
): Promise<PostSignRun> {
  const now = opts.now ?? Date.now;
  const byName = new Map(steps.map(step => [step.name, step] as const));
  const order = [...new Set([...(opts.carry ?? []), ...steps.map(step => step.name)])]
    .map(name => byName.get(name)).filter((step): step is PostSignStep => !!step);
  const values = new Map<string, unknown>();
  const timings: Record<string, { seconds: number; carried: boolean }> = {};
  const carried: string[] = [];
  let left = order.length;
  for (const step of order) {
    const available = Math.max(0, clock.remainingMs() - (opts.reserveMs ?? 0));
    const share = left > 0 ? Math.floor(available / left) : 0;
    if (share <= 0) {
      carried.push(step.name);
      timings[step.name] = { seconds: 0, carried: true };
      opts.progress?.(step.name, 0, true);
      left--;
      continue;
    }
    const started = now();
    let didCarry = false;
    try {
      const value = await withTickBudget(clock.slice(share, opts.reserveMs ?? 0), () => tickRead(Infinity, () => step.run()));
      values.set(step.name, value);
    } catch (error) {
      if (!(error instanceof TickBudgetExpired)) throw error;
      didCarry = true;
      carried.push(step.name);
    } finally {
      const seconds = Math.max(0, now() - started) / 1000;
      timings[step.name] = { seconds: Math.round(seconds * 10) / 10, carried: didCarry }; // not-policy: progress precision is one decimal second
      opts.progress?.(step.name, timings[step.name]!.seconds, didCarry);
      left--;
    }
  }
  return { values, timings, carried };
}
