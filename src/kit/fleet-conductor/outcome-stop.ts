import { brainKey } from './account-pin.js';
import { batchBrainKey } from './failed-goal-brain.js';
import type { GoalOutcome } from './execution-yield.js';
import type { BatchRow, Ledger } from './graph-nodes.js';

// FLEET-OUTCOME-STOP: stop only failing hosts and brains based on harvested outcomes,
// while healthy fleet members continue running. After cooldown, allow one trial batch;
// two consecutive good results lift the stop.

export interface OutcomeStopPolicy {
  readonly windowMin: number;
  readonly minResults: number;
  readonly cooldownMin: number;
  readonly reopenGood: number;
}

export interface OutcomeStopState {
  stoppedAt?: string;
  goodStreak?: number;
  lastProcessedAt?: string;
  clearedAt?: string;
  bad?: number;
  total?: number;
}

export interface OutcomeStopLedgerState {
  hosts?: Record<string, OutcomeStopState>;
  brains?: Record<string, OutcomeStopState>;
}

export interface OutcomeStopEvent {
  readonly targetType: 'host' | 'brain';
  readonly target: string;
  readonly action: 'stopped' | 're-stopped' | 'lifted';
  readonly enabled: boolean;
  readonly bad?: number;
  readonly total?: number;
  readonly failRatio?: number;
  readonly goodStreak?: number;
}

export interface OutcomeStopSyncResult {
  readonly stoppedHosts: Set<string>;
  readonly stoppedBrains: Set<string>;
  readonly trialHosts: Set<string>;
  readonly trialBrains: Set<string>;
  readonly events: OutcomeStopEvent[];
}

const DEFAULT_POLICY: OutcomeStopPolicy = {
  windowMin: 60,
  minResults: 5,
  cooldownMin: 15,
  reopenGood: 2,
};

const GOOD_CLASSES = new Set<string>([
  'pr',
  'commit',
  'closed-with-evidence',
  'verified-elsewhere',
  'handed-over',
  'product-finding',
  'past-promise',
]);

const NEUTRAL_CLASSES = new Set<string>(['cancelled', 'continue', 'no-change']);

export function outcomeStopPolicy(raw: unknown): OutcomeStopPolicy {
  if (raw === undefined) return DEFAULT_POLICY;
  const r = raw as Record<string, unknown>;
  const num = (k: string, max: number): number => {
    const v = r[k];
    if (typeof v !== 'number' || !Number.isFinite(v) || !(v > 0) || v > max) {
      throw new Error(`fleet-conductor policy: outcome_stop.${k} invalid`);
    }
    return Math.floor(v);
  };
  return {
    windowMin: num('window_min', 1440),
    minResults: num('min_results', 1000),
    cooldownMin: num('cooldown_min', 1440),
    reopenGood: num('reopen_good', 100),
  };
}

/** Goals that timed out or hit turn/wallclock limits are too large, not a host or brain failure. */
export function isTooLargeOutcome(
  o: Pick<GoalOutcome, 'class' | 'failureClass' | 'cause'>,
  timeCauses: readonly string[],
): boolean {
  if (o.class === 'timeout') return true;
  if (o.failureClass === 'wallclock' || o.failureClass === 'goal-timeout') return true;
  return !!o.cause && timeCauses.includes(o.cause);
}

/** Classify a harvested outcome as good (true), bad (false), or non-result (null). */
export function isGoodOutcome(o: Pick<GoalOutcome, 'class'>): boolean | null {
  if (GOOD_CLASSES.has(o.class)) return true;
  if (NEUTRAL_CLASSES.has(o.class)) return null;
  return false;
}

/** Extract the canonical brain key for a batch, matching `batchBrainKey` with fallback to `outcome.brainRan`. */
export function outcomeBrainKey(
  b: Pick<BatchRow, 'brain' | 'account' | 'brainRan' | 'versionBrain' | 'executionPath'>,
  o?: Pick<GoalOutcome, 'brainRan'>,
): string | null {
  return batchBrainKey(b) ?? (o?.brainRan ? brainKey(o.brainRan, null) : null);
}

/** True when a candidate brain identifier (payer, route, or payer:account) matches any key in `stopped`. */
export function isBrainStopped(
  stopped: ReadonlySet<string>,
  brain: { readonly payer?: string | null; readonly account?: string | null; readonly route?: string | null } | string | null | undefined,
): boolean {
  if (!stopped.size || !brain) return false;
  if (typeof brain === 'string') {
    return stopped.has(brain) || stopped.has(brain.split(':')[0]!);
  }
  const keys = [
    brain.payer && brain.account ? brainKey(brain.payer, brain.account) : null,
    brain.payer ?? null,
    brain.route ?? null,
  ].filter((k): k is string => !!k);
  return keys.some(k => stopped.has(k));
}

function activeBatchesFor(
  batches: Readonly<Record<string, BatchRow>>,
  targetType: 'host' | 'brain',
  target: string,
): number {
  let count = 0;
  for (const b of Object.values(batches)) {
    if (b.state !== 'placed') continue;
    if (targetType === 'host') {
      if (b.host === target) count++;
    } else {
      const k = outcomeBrainKey(b);
      if (k && (k === target || k.split(':')[0] === target || target.split(':')[0] === k)) count++;
    }
  }
  return count;
}

/**
 * Evaluate harvested outcomes per host and per brain and update `l.outcomeStops`.
 * When `enabled` is false, `l.outcomeStops` is not persisted and `stoppedHosts`/`stoppedBrains`
 * are returned empty so placement is unchanged, while `events` still records what would stop.
 */
export function syncOutcomeStops(
  l: Pick<Ledger, 'batches' | 'outcomeStops'>,
  policy: OutcomeStopPolicy,
  opts: {
    readonly failRatio: number;
    readonly enabled: boolean;
    readonly now: Date;
    readonly timeCauses: readonly string[];
  },
): OutcomeStopSyncResult {
  const nowMs = opts.now.getTime();
  const windowMs = policy.windowMin * 60_000;
  const cooldownMs = policy.cooldownMin * 60_000;

  const hostOutcomes = new Map<string, Array<{ atMs: number; ok: boolean }>>();
  const brainOutcomes = new Map<string, Array<{ atMs: number; ok: boolean }>>();

  for (const b of Object.values(l.batches)) {
    if (!b.outcomes?.length) continue;
    if (b.state !== 'harvested' && !b.finishedAt) continue;
    const atMs = Date.parse(b.finishedAt ?? b.at);
    if (!Number.isFinite(atMs) || atMs > nowMs) continue;

    for (const o of b.outcomes) {
      if (isTooLargeOutcome(o, opts.timeCauses)) continue;
      const ok = isGoodOutcome(o);
      if (ok === null) continue;

      if (b.host) {
        let arr = hostOutcomes.get(b.host);
        if (!arr) { arr = []; hostOutcomes.set(b.host, arr); }
        arr.push({ atMs, ok });
      }
      const brain = outcomeBrainKey(b, o);
      if (brain) {
        let arr = brainOutcomes.get(brain);
        if (!arr) { arr = []; brainOutcomes.set(brain, arr); }
        arr.push({ atMs, ok });
      }
    }
  }

  const state: OutcomeStopLedgerState = opts.enabled
    ? (l.outcomeStops ??= {})
    : structuredClone(l.outcomeStops ?? {});

  const stoppedHosts = new Set<string>();
  const stoppedBrains = new Set<string>();
  const trialHosts = new Set<string>();
  const trialBrains = new Set<string>();
  const events: OutcomeStopEvent[] = [];

  const evaluateDimension = (
    targetType: 'host' | 'brain',
    outcomesMap: Map<string, Array<{ atMs: number; ok: boolean }>>,
    storeKey: 'hosts' | 'brains',
    stoppedOut: Set<string>,
    trialOut: Set<string>,
  ) => {
    const store = (state[storeKey] ??= {});
    const targets = new Set([...outcomesMap.keys(), ...Object.keys(store)]);
    for (const target of targets) {
      const outcomes = (outcomesMap.get(target) ?? []).sort((a, b) => a.atMs - b.atMs);
      let row = store[target];

      if (row?.stoppedAt) {
        const stoppedMs = Date.parse(row.stoppedAt);
        const cursorMs = Math.max(stoppedMs, Date.parse(row.lastProcessedAt ?? '') || 0);
        for (const o of outcomes) {
          if (o.atMs <= cursorMs) continue;
          if (o.ok) {
            row.goodStreak = (row.goodStreak ?? 0) + 1;
            row.lastProcessedAt = new Date(o.atMs).toISOString();
            if (row.goodStreak >= policy.reopenGood) {
              events.push({
                targetType,
                target,
                action: 'lifted',
                enabled: opts.enabled,
                goodStreak: row.goodStreak,
              });
              row = { clearedAt: new Date(o.atMs).toISOString() };
              store[target] = row;
              break;
            }
          } else {
            row.stoppedAt = new Date(o.atMs).toISOString();
            row.goodStreak = 0;
            row.lastProcessedAt = new Date(o.atMs).toISOString();
            events.push({
              targetType,
              target,
              action: 're-stopped',
              enabled: opts.enabled,
            });
          }
        }
      }

      if (!row?.stoppedAt) {
        const clearedMs = Date.parse(row?.clearedAt ?? '') || 0;
        const recent = outcomes.filter(
          o => o.atMs >= nowMs - windowMs && (!clearedMs || o.atMs > clearedMs),
        );
        const total = recent.length;
        const bad = recent.filter(o => !o.ok).length;
        if (total >= policy.minResults && bad / total > opts.failRatio) {
          row = {
            stoppedAt: opts.now.toISOString(),
            goodStreak: 0,
            lastProcessedAt: opts.now.toISOString(),
            bad,
            total,
          };
          store[target] = row;
          events.push({
            targetType,
            target,
            action: 'stopped',
            enabled: opts.enabled,
            bad,
            total,
            failRatio: bad / total,
          });
        }
      }

      if (opts.enabled && row?.stoppedAt) {
        const elapsed = nowMs - Date.parse(row.stoppedAt);
        if (elapsed < cooldownMs) {
          stoppedOut.add(target);
        } else {
          trialOut.add(target);
          if (activeBatchesFor(l.batches, targetType, target) > 0) {
            stoppedOut.add(target);
          }
        }
      }
    }
    if (opts.enabled && !Object.keys(store).length) {
      delete state[storeKey];
    }
  };

  evaluateDimension('host', hostOutcomes, 'hosts', stoppedHosts, trialHosts);
  evaluateDimension('brain', brainOutcomes, 'brains', stoppedBrains, trialBrains);

  if (opts.enabled && !state.hosts && !state.brains) {
    delete l.outcomeStops;
  }

  return { stoppedHosts, stoppedBrains, trialHosts, trialBrains, events };
}
