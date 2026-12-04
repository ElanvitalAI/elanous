// OP-PULSE-MEASURE-WRITER — a soft time budget for one graph step that reads many ledgers in a row.
//
// S: the op-pulse measure step (cmd:trigger-pulse-measure) chains ~10 probes (git fetch · checklist · hand pool · triage ·
//    unified usage · world digest · next-action planner · throughput controller · world lens). Each one fails open, but
//    nothing bounds their sum.
// C: on a loaded HQ (12-04 gcp1 load 80–90) the sum passed the recipe's hard kill (120 s) on every run from 02:58Z to
//    08:56Z. The kill dropped every write at the end of the chain — the hourly verdict row (loops/throughput-controller.jsonl)
//    among them — so `eln fed kpi` read landed/h 0 and the capacity loop measured stale numbers. Nothing said so.
// Q: how does a step keep its must-write rows on a slow host without raising its timeout?
// A: the step gets a soft deadline from its graph YAML (node input `budget`). Must-write work runs first; each optional
//    probe asks the budget before it starts and is skipped once the deadline passed — listed as «<probe>(over budget)» in
//    the row's `unmeasured`, never read as zero. Child-process timeouts are clamped to the time left, so one slow CLI
//    cannot eat the hard kill either.
//
// Three faces: observe = the `unmeasured` list names every skipped probe · judge = the deadline (YAML) · repair = the row is
// still written (or an UNMEASURED row) and the next pulse measures again.

/** A soft deadline for one step. An unbounded budget never skips (CLI / manual runs keep their full reads). */
export interface StepBudget {
  /** Milliseconds left (Infinity when unbounded; ≤ 0 once the deadline passed). */
  left(): number;
  /** true = the deadline passed: the caller skips this optional probe; `label(over budget)` joins `unmeasured`. */
  skip(label: string, unmeasured: string[]): boolean;
  /** A child-process timeout: `capMs` clamped to the time left (at least 1 ms — a passed deadline still bounds the call). */
  timeout(capMs: number): number;
  /** A sub-budget: at most `ms` from now and never past this budget's own deadline (null `ms` = this budget's deadline). */
  slice(ms: number | null): StepBudget;
}

export const OVER_BUDGET = 'over budget';

export function stepBudget(ms: number | null | undefined, clock: () => number = Date.now): StepBudget {
  const deadline = typeof ms === 'number' && Number.isFinite(ms) && ms > 0 ? clock() + ms : Infinity;
  return budgetUntil(deadline, clock);
}

function budgetUntil(deadline: number, clock: () => number): StepBudget {
  const left = () => deadline - clock();
  return {
    left,
    skip(label, unmeasured) {
      if (left() > 0) return false;
      unmeasured.push(`${label}(${OVER_BUDGET})`);
      return true;
    },
    timeout(capMs) { return Math.max(1, Math.min(capMs, left())); },
    slice(ms) {
      const own = typeof ms === 'number' && Number.isFinite(ms) && ms > 0 ? clock() + ms : Infinity;
      return budgetUntil(Math.min(deadline, own), clock);
    },
  };
}

/** The unbounded budget (every probe runs; timeouts stay at their caps). */
export const UNBOUNDED: StepBudget = stepBudget(null);

/**
 * The step budget declared in a graph node's input (YAML):
 *   budget: { total_ms: <soft deadline of the step>, throughput_ms: <the verdict row's share — it runs first> }
 * A missing or non-positive number = unbounded (the recipe's hard timeout is then the only bound).
 */
export function budgetMsOf(nodeInput: Record<string, unknown> | undefined, key: 'total_ms' | 'throughput_ms'): number | null {
  const b = nodeInput?.budget;
  if (!b || typeof b !== 'object' || Array.isArray(b)) return null;
  const v = (b as Record<string, unknown>)[key];
  return typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : null;
}
