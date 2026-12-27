import { AsyncLocalStorage } from 'node:async_hooks';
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

export function createPhaseClock(clock: () => number = Date.now, onEnter?: (name: string, phases: Record<string, number>) => void): PhaseClock {
  const acc = new Map<string, number>();
  const add = (name: string, ms: number): void => { acc.set(name, (acc.get(name) ?? 0) + Math.max(0, ms)); };
  const phases = () => Object.fromEntries([...acc].map(([k, ms]) => [k, Math.round(ms / 100) / 10]));
  return {
    add,
    time<T>(name: string, fn: () => T): T {
      const t0 = clock();
      onEnter?.(name, phases());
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
    phases,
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

/** The round after one that was cut in its body signs for `recoveryMaxSec` only. That time belongs to signing, so it starts when
 *  planning has ended (planning alone takes minutes); it never goes past `latestMs`, which leaves room for the report. */
export function signEndAfterPlanning(planEndMs: number, signEndMs: number, recovery: { readonly windowMs: number; readonly latestMs: number | null } | undefined): number {
  if (!recovery) return signEndMs;
  return Math.min(recovery.latestMs ?? Infinity, Math.max(signEndMs, planEndMs + recovery.windowMs));
}

/** Cooperative deadline shared by a tick and its I/O. A slice can only shorten its parent. */
export interface TickBudget<State = never> {
  remainingMs(): number;
  hasTime(reserveMs?: number): boolean;
  timeoutMs(capMs?: number): number;
  slice(limitMs: number, reserveMs?: number): TickBudget;
  checkpoint(state: State): void;
  resumeFrom(): State | undefined;
}

export function budget<State = never>(
  policyKey: string,
  policies: Readonly<Record<string, number>>,
  opts: { clock?: () => number; startedMs?: number; load?: () => State | undefined; save?: (state: State) => void } = {},
): TickBudget<State> {
  const clock = opts.clock ?? Date.now;
  const seconds = policies[policyKey];
  if (seconds !== undefined && (!Number.isFinite(seconds) || seconds < 0)) throw new Error(`Invalid tick budget: ${policyKey}`);
  const end = (opts.startedMs ?? clock()) + (seconds ?? Infinity) * 1000; // not-policy: unit conversion
  const make = <T>(deadline: number, load?: () => T | undefined, save?: (state: T) => void): TickBudget<T> => {
    const remainingMs = () => Math.max(0, deadline - clock());
    return {
      remainingMs,
      hasTime: (reserveMs = 0) => remainingMs() > reserveMs,
      timeoutMs: (capMs = Infinity) => Math.max(0, Math.floor(Math.min(capMs, remainingMs()))),
      slice: (limitMs, reserveMs = 0) => make<never>(Math.min(deadline - reserveMs, clock() + limitMs)),
      checkpoint: state => save?.(state),
      resumeFrom: () => load?.(),
    };
  };
  return make(end, opts.load, opts.save);
}

/** Scope remaining time to transports without changing their callers outside a tick. */
const active = new AsyncLocalStorage<readonly TickBudget<unknown>[]>();
export const withTickBudget = <T>(clock: TickBudget<unknown>, run: () => T): T =>
  active.run([...(active.getStore() ?? []), clock], run);
/** Run one stage on its own clock instead of the enclosing ones: time the tick promised it and an earlier stage already spent. */
export const withOwnTickBudget = <T>(clock: TickBudget<unknown>, run: () => T): T => active.run([clock], run);
/** Give one stage a shorter deadline while retaining all enclosing reserves. */
export function withTickSlice<T>(limitMs: number, run: () => T): T {
  const clock = active.getStore()?.at(-1);
  return clock ? withTickBudget(clock.slice(limitMs), run) : run();
}
export const tickTimeoutMs = (capMs: number): number =>
  (active.getStore() ?? []).reduce((remaining, clock) => clock.timeoutMs(remaining), capMs);
export const tickHasTime = (): boolean => active.getStore()?.every(clock => clock.hasTime()) ?? true;

export class TickBudgetExpired extends Error {
  constructor() { super('tick budget exhausted'); }
}

const LATE_MS = 5_000;   // not-policy: the most one read gets back of the time the loop was held
/** Bound an external read or other cancellable call. Rejecting a read never commits its result. */
export async function tickRead<T>(capMs: number, read: (signal?: AbortSignal) => Promise<T> | T): Promise<T> {
  const ms = tickTimeoutMs(capMs);
  if (ms <= 0) throw new TickBudgetExpired();
  if (!Number.isFinite(ms)) return read();
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const answer = read(controller.signal);
    return await Promise.race([
      new Promise<never>((_, reject) => {
        const end = (): void => { reject(new TickBudgetExpired()); controller.abort(); };
        const due = Date.now() + ms;
        timer = setTimeout(() => {
          // A synchronous read of the round can hold the loop past this moment while the answer already waits at the socket.
          // The time nobody could listen is not the answer's: it gets that much more, once, and never more than LATE_MS.
          const late = Math.min(Date.now() - due, LATE_MS);
          if (late < 100) end(); else timer = setTimeout(end, late); // not-policy: a timer is some milliseconds late by itself · the wait: see above
        }, ms); // the wait: the limit of this read
      }),
      answer,
    ]);
  } finally { clearTimeout(timer); }
}
