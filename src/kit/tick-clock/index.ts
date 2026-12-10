// JUDGE-BUTLER-PRESIGN-TIME (12-07 11:33Z · OP): the butler's tick clock — per-phase elapsed seconds ⊕ the sign deadline.
//
// S: last-tick.json showed queue 192 · body usedSec 559 · deferredSigns 95 — the sign deadline was process start + wall (1440 s)
//    − tail (300 s), and ~14 min went BEFORE the body (collect up to collect_hard_budget_sec 600 · boot · setup), so the sign pass
//    got the leftover (4–7 signs per tick · median judge wait ~800 min).
// C/Q: which phase eats the wall clock, and how does the sign pass keep a share without the tick passing its wall budget?
// A: (1) every phase is timed and written to last-tick.json `budget.phases` (sec) — the next measurement names the slow phase;
//    (2) the pre-body passes are capped so the body starts with ≥ tick_sign_min_sec of wall left (collect's hard budget shrinks to
//        fit), and (3) the sign deadline is measured from the body start: body start + tick_sign_min_sec, never earlier than
//        (wall − tail) and never later than the wall budget itself (the tick is never killed · JUDGE-TICK-COMPLETE carry-over stays).
// Shared kit (plugin-first: no agent-specific TS) · pure, no I/O — the judge-butler tick runner (src/loop-agent/v3/kind-runners.ts) supplies the clock and the numbers from agent.yaml.

/** Per-phase wall clock: time(name, fn) accumulates elapsed ms under `name` (sync or async) · phases() → seconds (0.1 s). */
export interface PhaseClock {
  time<T>(name: string, fn: () => T): T;
  add(name: string, ms: number): void;
  phases(): Record<string, number>;
}

export function createPhaseClock(clock: () => number = Date.now): PhaseClock {
  const acc = new Map<string, number>();
  const add = (name: string, ms: number): void => { acc.set(name, (acc.get(name) ?? 0) + Math.max(0, ms)); };
  return {
    add,
    time<T>(name: string, fn: () => T): T {
      const t0 = clock();
      let out: T;
      try { out = fn(); } catch (e) { add(name, clock() - t0); throw e; }
      if (out && typeof (out as { then?: unknown }).then === 'function') {
        return (out as unknown as Promise<unknown>).then(
          (v) => { add(name, clock() - t0); return v; },
          (e) => { add(name, clock() - t0); throw e; },
        ) as unknown as T;
      }
      add(name, clock() - t0);
      return out;
    },
    // seconds with one decimal (ms → s: /1000 · ×10 /10 = one decimal)
    phases: () => Object.fromEntries([...acc].map(([k, ms]) => [k, Math.round(ms / 100) / 10])),
  };
}

/** Wrap the named function members of `ports` so each call's elapsed time lands under `port.<name>` (sign · freshFacts · E4 ·
 *  sim scenes …) — the body's inner phases without touching the sign loop (body.ts). Absent members stay absent. */
export function timedPorts<P extends object>(ports: P, pc: PhaseClock, names: readonly string[]): P {
  const out: Record<string, unknown> = { ...(ports as Record<string, unknown>) };
  for (const n of names) {
    const f = out[n];
    if (typeof f !== 'function') continue;
    out[n] = (...args: unknown[]) => pc.time(`port.${n}`, () => (f as (...a: unknown[]) => unknown).apply(ports, args));
  }
  return out as P;
}

export interface TickWall {
  /** The tick process's start (the trigger's cap counts from here). */
  readonly processStartMs: number;
  /** agent.yaml tick_wall_budget_sec · null = no wall budget (no deadline). */
  readonly wallSec: number | null;
  /** agent.yaml tick_tail_reserve_sec. */
  readonly tailSec: number;
  /** agent.yaml tick_sign_min_sec — the sign pass's guaranteed share from the body start (0 = the old process-start deadline). */
  readonly signMinSec: number;
}

/** The collect pass's hard budget so the body still starts with signMinSec ⊕ tail ⊕ `afterCollectSec` (smart · setup) of wall
 *  left. Never above the policy's own hard budget; never below the soft budget (the pass always reads its stalest PRs). */
export function collectHardBudgetSec(w: TickWall, nowMs: number, policy: { budgetSec: number; hardBudgetSec: number }, afterCollectSec: number): number {
  if (w.wallSec === null || w.signMinSec <= 0) return policy.hardBudgetSec;
  const elapsedSec = (nowMs - w.processStartMs) / 1000;
  const room = Math.floor(w.wallSec - w.tailSec - w.signMinSec - afterCollectSec - elapsedSec);
  return Math.max(Math.min(policy.budgetSec, policy.hardBudgetSec), Math.min(policy.hardBudgetSec, room));
}

/** Epoch ms past which no new sign starts — measured from the body start: bodyStart + signMinSec, at least (wall − tail) from the
 *  process start (the old deadline · a fast pre-body keeps its extra room) and never past the wall budget (process start + wall).
 *  null = no wall budget. */
export function signDeadlineMs(w: TickWall, bodyStartMs: number): number | null {
  if (w.wallSec === null) return null;
  const wallEnd = w.processStartMs + w.wallSec * 1000;
  const old = wallEnd - w.tailSec * 1000;
  return Math.min(wallEnd, Math.max(old, bodyStartMs + w.signMinSec * 1000));
}
