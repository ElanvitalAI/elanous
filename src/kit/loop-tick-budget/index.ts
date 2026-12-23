/**
 * LOOP-TICK-BUDGET-INCREMENTAL (0.4.10 P0 · child of ELAN-RUNTIME-GAPS-FROM-CHAOS) — the elan v2 runtime rule for a loop tick that
 * walks a list of items (PRs · cells · hosts · runs).
 *
 * S: 12-09 the review loop's tick walked every waiting PR with git identity reads (20–38 min at load 70+), was killed at the 30-min
 *    run timeout with nothing kept, and the next tick started the same walk from the top (livelock) — its liveness (last-tick.json)
 *    was written only at the tick's end, so the loop looked «running» for hours. train-manager · the land graph decide budget ·
 *    bottleneck doctor · guardian pulse share the shape.
 * C: tick work grew with the item list, not with what changed; progress and liveness lived only at the end of the tick.
 * A: (1) dirty set — an item is walked only when its fingerprint (cheap facts from cards/ledgers, never a git scan) differs from the
 *    fingerprint it was last done with; (2) priority order — rank, then oldest `since`, then key; (3) time budget from
 *    graphs/policies/loop-tick-budget.yaml; (4) a checkpoint after EVERY item (done fingerprint ⊕ heartbeat ⊕ cursor) — a kill keeps
 *    the done part and the next tick resumes; (5) liveness = the last finished item's heartbeat, not the tick's end; (6) back-pressure
 *    when the dirty set has not fit the budget `back_pressure_after_ticks` ticks in a row.
 * 세 얼굴: 관측 = the progress file (heartbeatAt · processed · deferred · deferredTicks) / 판단 근거 = the policy YAML /
 *          수복과 인계 = carry-over by fingerprint · back-pressure signal for the stage owner · stale heartbeat = stuck tick.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { parse } from 'yaml';
import { withOpsValuesText } from '../ops-values/reader.js';

export const LOOP_TICK_BUDGET_POLICY_FILE = resolve(import.meta.dir, '../../../graphs/policies/loop-tick-budget.yaml');

export interface TickBudgetPolicy {
  readonly budgetMs: number;
  readonly startReserveMs?: number;
  readonly startMinPerTick?: number;
  readonly settleMinPerTick?: number;
  readonly settleMinRemainingMs?: number;
  /** Time that belongs to settles alone, counted from the first settle of the tick (observation and the brain cannot spend it). */
  readonly settleReserveMs?: number;
  readonly heartbeatStaleMs: number;
  readonly backPressureAfterTicks: number;
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const posInt = (v: unknown, name: string): number => {
  if (typeof v !== 'number' || !Number.isInteger(v) || v < 1) throw new Error(`loop tick budget policy: ${name} must be a positive integer`);
  return v;
};

/** Parse the policy text — `defaults` required (every key) · `agents.<id>` may override any key. */
export function parseTickBudgetPolicy(text: string, agent?: string): TickBudgetPolicy {
  const root = parse(text) as unknown;
  if (!isObj(root) || !isObj(root.defaults)) throw new Error('loop tick budget policy: defaults missing');
  const own = agent && isObj(root.agents) && isObj(root.agents[agent]) ? root.agents[agent] as Record<string, unknown> : {};
  const pick = (k: string) => own[k] ?? (root.defaults as Record<string, unknown>)[k];
  const budgetMs = posInt(pick('budget_sec'), 'budget_sec') * 1000;
  const reserve = pick('start_reserve_ms');
  const min = pick('start_min_per_tick');
  const settleMin = pick('settle_min_per_tick');
  const settleRoom = pick('settle_min_remaining_ms');
  const settleReserve = pick('settle_reserve_ms');
  const startReserveMs = reserve === undefined ? undefined : posInt(reserve, 'start_reserve_ms');
  if (startReserveMs !== undefined && startReserveMs >= budgetMs) throw new Error('loop tick budget policy: start_reserve_ms must be below budget');
  return {
    budgetMs,
    ...(startReserveMs === undefined ? {} : { startReserveMs }),
    ...(min === undefined ? {} : { startMinPerTick: posInt(min, 'start_min_per_tick') }),
    ...(settleMin === undefined ? {} : { settleMinPerTick: posInt(settleMin, 'settle_min_per_tick') }),
    ...(settleRoom === undefined ? {} : { settleMinRemainingMs: posInt(settleRoom, 'settle_min_remaining_ms') }),
    ...(settleReserve === undefined ? {} : { settleReserveMs: posInt(settleReserve, 'settle_reserve_ms') }),
    heartbeatStaleMs: posInt(pick('heartbeat_stale_sec'), 'heartbeat_stale_sec') * 1000,
    backPressureAfterTicks: posInt(pick('back_pressure_after_ticks'), 'back_pressure_after_ticks'),
  };
}

export function loadTickBudgetPolicy(agent?: string, path = process.env.ELANOUS_LOOP_TICK_BUDGET_POLICY ?? LOOP_TICK_BUDGET_POLICY_FILE): TickBudgetPolicy {
  const text = readFileSync(path, 'utf8');
  // Only the shipped policy takes ledger values. A test's own policy file is read as written.
  return parseTickBudgetPolicy(path === LOOP_TICK_BUDGET_POLICY_FILE ? withOpsValuesText('loop-tick-budget.yaml', text) : text, agent);
}

/** The part of a tick that belongs to acting, and how old a last answer may be when a question is late. */
export function loadObserveShare(path = LOOP_TICK_BUDGET_POLICY_FILE): { readonly actShare: number; readonly lastAnswerMaxMs: number } {
  const d = (parse(withOpsValuesText('loop-tick-budget.yaml', readFileSync(path, 'utf8'))) as { defaults: Record<string, unknown> }).defaults;
  const share = Number(d.act_share);
  if (!(share > 0 && share < 1)) throw new Error('loop tick budget policy: act_share must be between 0 and 1');
  return { actShare: share, lastAnswerMaxMs: posInt(d.last_answer_max_min, 'last_answer_max_min') * 60_000 };
}

/** One item of a tick: `fingerprint` = the cheap facts that, when changed, make the item worth walking again. */
export interface TickItem {
  readonly key: string;
  readonly fingerprint: string;
  /** Lower first (P0 = 0). */
  readonly rank: number;
  /** ISO time the item started waiting (older first inside a rank). */
  readonly since?: string;
}

export interface TickProgress {
  v: 1;
  tickId: string;
  startedAt: string;
  /** Liveness: the last time an item finished (or the tick started). */
  heartbeatAt: string;
  /** key → fingerprint it was last done with (pruned to the current item set at every checkpoint). */
  done: Record<string, string>;
  /** The item being walked now (cursor) · null between items. */
  cursor: string | null;
  processed: number;
  dirty: number;
  deferred: number;
  /** Consecutive ticks that ended with dirty items left over. */
  deferredTicks: number;
  endedAt?: string;
}

export function readTickProgress(file: string): TickProgress | null {
  try {
    const p = JSON.parse(readFileSync(file, 'utf8')) as Partial<TickProgress>;
    if (p.v !== 1 || !isObj(p.done)) return null;
    return p as TickProgress;
  } catch { return null; }
}

export function writeTickProgress(file: string, p: TickProgress): void {
  if (!existsSync(dirname(file))) mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(p));
  renameSync(tmp, file);
}

/** Items whose fingerprint differs from the one they were last done with — priority order (rank · oldest since · key). */
export function dirtyItems<T extends TickItem>(items: readonly T[], progress: Pick<TickProgress, 'done'> | null): T[] {
  const done = progress?.done ?? {};
  return items.filter(i => done[i.key] !== i.fingerprint)
    .sort((a, b) => a.rank - b.rank || (a.since ?? '').localeCompare(b.since ?? '') || a.key.localeCompare(b.key));
}

export interface TickOutcome {
  readonly processed: readonly string[];
  readonly dirty: number;
  readonly clean: number;
  readonly deferred: number;
  readonly deferredTicks: number;
  readonly backPressure: boolean;
  readonly progress: TickProgress;
}

/**
 * Walk the dirty items in priority order inside the budget · checkpoint after every item. `work` may throw: that item is NOT marked
 * done (it is walked again next tick) and the walk goes on. A process kill mid-item loses only that item.
 */
export async function runBudgetedTick<T extends TickItem>(o: {
  readonly items: readonly T[];
  readonly file: string;
  readonly policy: TickBudgetPolicy;
  readonly tickId: string;
  readonly now?: () => number;
  readonly work: (item: T) => unknown | Promise<unknown>;
  readonly onError?: (item: T, error: unknown) => void;
}): Promise<TickOutcome> {
  const now = o.now ?? Date.now;
  const start = now();
  const prev = readTickProgress(o.file);
  const live = new Set(o.items.map(i => i.key));
  const done: Record<string, string> = {};
  for (const [k, fp] of Object.entries(prev?.done ?? {})) if (live.has(k)) done[k] = fp;
  const dirty = dirtyItems(o.items, { done });
  const p: TickProgress = {
    v: 1, tickId: o.tickId, startedAt: new Date(start).toISOString(), heartbeatAt: new Date(start).toISOString(),
    done, cursor: null, processed: 0, dirty: dirty.length, deferred: dirty.length, deferredTicks: prev?.deferredTicks ?? 0,
  };
  writeTickProgress(o.file, p);
  const processed: string[] = [];
  for (const item of dirty) {
    if (now() - start >= o.policy.budgetMs) break;
    p.cursor = item.key;
    writeTickProgress(o.file, p);
    try {
      await o.work(item);
      p.done[item.key] = item.fingerprint;
      processed.push(item.key);
    } catch (e) {
      try { o.onError?.(item, e); } catch { /* observation only */ }
    }
    p.processed += 1;
    p.deferred = dirty.length - p.processed;
    p.cursor = null;
    p.heartbeatAt = new Date(now()).toISOString();
    writeTickProgress(o.file, p);
  }
  p.deferredTicks = p.deferred > 0 ? p.deferredTicks + 1 : 0;
  p.endedAt = new Date(now()).toISOString();
  writeTickProgress(o.file, p);
  return {
    processed, dirty: dirty.length, clean: o.items.length - dirty.length, deferred: p.deferred, deferredTicks: p.deferredTicks,
    backPressure: p.deferredTicks >= o.policy.backPressureAfterTicks, progress: p,
  };
}

/** Liveness = progress: alive while an item finished (or the tick started) within heartbeat_stale_sec. */
export function tickLiveness(p: Pick<TickProgress, 'heartbeatAt' | 'endedAt' | 'cursor'> | null, nowMs: number, policy: Pick<TickBudgetPolicy, 'heartbeatStaleMs'>): { alive: boolean; ageMs: number | null; line: string } {
  if (!p) return { alive: false, ageMs: null, line: 'no tick progress recorded' };
  const age = nowMs - Date.parse(p.heartbeatAt);
  if (!Number.isFinite(age)) return { alive: false, ageMs: null, line: 'tick heartbeat unreadable' };
  const alive = age <= policy.heartbeatStaleMs;
  return { alive, ageMs: age, line: alive ? `last item ${Math.round(age / 1000)} s ago` : `stuck — no item finished for ${Math.round(age / 1000)} s${p.cursor ? ` (on ${p.cursor})` : ''}` };
}

/** The back-pressure line for the stage owner (null = the dirty set fits). */
export function backPressureLine(agent: string, o: Pick<TickOutcome, 'backPressure' | 'dirty' | 'processed' | 'deferred' | 'deferredTicks'>): string | null {
  if (!o.backPressure) return null;
  return `[${agent} · back-pressure] dirty ${o.dirty} · fit ${o.processed.length}/tick · left ${o.deferred} · ${o.deferredTicks} ticks in a row — add capacity or lower intake`;
}
