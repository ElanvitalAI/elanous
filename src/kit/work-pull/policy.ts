import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { parseStimulusPolicy, type StimulusPolicy } from './stimulus.js';
import { parseOwnershipPolicy, type OwnershipPolicy } from './ownership.js';

export type ProgressSignal = 'claim' | 'cell-change' | 'activity' | 'pr-update';
export type BlockResolve = 'reply-to' | 'cell-ref' | 'cell-touch' | 'addressed-mail';
const PROGRESS: readonly ProgressSignal[] = ['claim', 'cell-change', 'activity', 'pr-update'];
const RESOLVE: readonly BlockResolve[] = ['reply-to', 'cell-ref', 'cell-touch', 'addressed-mail'];

export interface FixtureMarkers {
  readonly ids: readonly string[];
  readonly done: readonly string[];
  readonly bareFileSuffixes: readonly string[];
}

export function fixtureMarkerMatch(
  cell: { readonly id: string; readonly status?: string; readonly doneCriterion?: string },
  markers: FixtureMarkers | undefined,
): 'id' | 'doneCriterion' | undefined {
  if (cell.status !== 'yellow' || !markers) return undefined;
  const done = cell.doneCriterion?.trim() ?? '';
  const bareFixture = /^[\w.-]+$/.test(done) && markers.bareFileSuffixes.some((suffix) => done.endsWith(suffix));
  return markers.ids.includes(cell.id) ? 'id'
    : markers.done.includes(done) || bareFixture ? 'doneCriterion' : undefined;
}

export interface PullPolicy {
  readonly roster?: { must: number; main: number; reserve: number; /** how long OP's order for one board still orders the boards after it · 0 = never */ carryDays: number };
  readonly coordinatorDepths: readonly number[];
  readonly priorities: readonly string[];
  readonly reserveMarkers: readonly string[];
  readonly fixtureMarkers?: FixtureMarkers;
  readonly neverMarkers: readonly string[];
  readonly writerLeaseMin: number;
  readonly absentOwnerGraceMin?: number;
  readonly progress: readonly ProgressSignal[];
  readonly blockResolve: readonly BlockResolve[];
  /** ASSIGN-SINGLE-WRITER-AT-DOOR — an open PR (draft too) naming a cell, from another seat, holds the cell this many
   *  minutes past its last update (`door.open_pr_hold_min`). */
  readonly doorPrHoldMin: number;
  /** WORK-NEXT-CURRENT-BOARD-FIRST — how many later scheduled boards a pull falls through to when every earlier board has
   *  0 claimable (`fallthrough.next_boards` · 0 = the working board only). */
  readonly fallthroughBoards: number;
  /** WORK-BLOCK-CLOCK — `block.clock` (null = no clock: the pre-policy board, a block waits forever). */
  readonly blockClock: BlockClock | null;
  /** WORK-BLOCK-KIND — `block.kinds` · `block.refuse_kinds` · `block.default_kind` (empty kinds = no kind check). */
  readonly blockKinds: readonly string[];
  readonly blockRefuseKinds: readonly string[];
  readonly blockDefaultKind: string;
  /** BLOCK-CHURN-AT-DOOR ② — unanswered blocks one hand may hold at a time, every board (`block.open_blocks_per_hand` ·
   *  null = no cap: the pre-cap board). */
  readonly blockMaxOpenPerHand: number | null;
  /** BLOCK-CHURN-AT-DOOR ③ — does a re-blocked cell get the 15-min re-offer to its hand after the answer
   *  (`block.reoffer_after_reblock` · absent = true: the pre-rule board)? */
  readonly reofferAfterReblock: boolean;
  /** WORK-STIMULUS-PULL — Bonabeau·Theraulaz stimulus-threshold pull & supply-hole policy (`stimulus:` · null = off). */
  readonly stimulus: StimulusPolicy | null;
  /** WORK-NEXT-ALL-ACTIVE-VERSIONS ② — a coordinator-held cell the coordinator ITSELF changed last stays with it this many
   *  minutes before a pool hand may take it as writer (`coordinator_hold_min` · absent/0 = no hold: lent at once). */
  readonly coordinatorHoldMin?: number;
  /** WORK-NEXT-NO-SIDE-LS-CHILD — the shared owners'-activity pane read (`panes.ttl_s` · `panes.max_stale_s`): a read
   *  younger than ttl is used as is · up to max_stale is used while one in-process refresh runs · older = «panes unreadable»
   *  (every owner counts as active · no lease is taken). Absent = {@link PANES_CACHE_DEFAULT}. */
  readonly panesCache?: PanesCachePolicy;
  /** WORK-NEXT-NO-SIDE-LS-CHILD ② — the TUI idle knock (`knock.interval_s` · `knock.empty_backoff_max_s`): one pull every
   *  interval; after a «일감 0» the next pull waits interval × 2^streak up to empty_backoff_max (a claim resets it).
   *  Absent = {@link KNOCK_DEFAULT}. */
  readonly knock?: KnockPolicy;
  /** CELL-OWNERSHIP-SPLIT — `ownership:` (owner = accountable · executor = the leased hand). Absent = the pre-split pull. */
  readonly ownership?: OwnershipPolicy;
}

export interface PanesCachePolicy { readonly ttlMs: number; readonly maxStaleMs: number; /** how long `work next` waits for a refresh before it walks on what it has */ readonly refreshWaitMs?: number }
export interface KnockPolicy { readonly intervalMs: number; readonly emptyBackoffMaxMs: number }
/** The pre-policy values (an unreadable / older policy file): the knock every 60 s with no backoff (its old literal). */
export const PANES_CACHE_DEFAULT: PanesCachePolicy = { ttlMs: 30_000, maxStaleMs: 300_000, refreshWaitMs: 3_000 };
export const KNOCK_DEFAULT: KnockPolicy = { intervalMs: 60_000, emptyBackoffMaxMs: 60_000 };

/** WORK-BLOCK-CLOCK — minutes from the block row's `at` (graphs/policies/work-pull.yaml `block.clock`). */
export interface BlockClock {
  readonly answerMin: number; readonly escalateMin: number; readonly releaseMin: number;
  /** The first climb rung (= escalateLadder[0]) — the owner fallback when the awaited seat has no coordinator. */
  readonly escalateTo: string;
  /** BLOCK-CHURN-AT-DOOR ④ — the climb ladder (`block.clock.escalate_to` list · a string = one rung): {@link climbTarget}. */
  readonly escalateLadder: readonly string[];
  readonly sender: string;
}

/** The board before this policy (fail-open): depth-2 coordinators only · P0>P1>P2 · no roster classes · the 45-min
 *  lease on claim/cell/activity · a block answered by any later mail to the hand or its coordinator. */
export const legacyPullPolicy = (): PullPolicy => {
  const writerLeaseMin = 45;
  return {
    coordinatorDepths: [2], priorities: ['P0', 'P1', 'P2'], reserveMarkers: [], neverMarkers: [],
    writerLeaseMin, progress: ['claim', 'cell-change', 'activity'], blockResolve: ['reply-to', 'addressed-mail'],
    doorPrHoldMin: writerLeaseMin, fallthroughBoards: 0,
    blockClock: null, blockKinds: [], blockRefuseKinds: [], blockDefaultKind: 'question', blockMaxOpenPerHand: null, reofferAfterReblock: true,
    stimulus: null, coordinatorHoldMin: 0, panesCache: PANES_CACHE_DEFAULT, knock: KNOCK_DEFAULT,
  };
};

/** Lease duration for an owned yellow cell on a board without a pull policy. */
export const LEASE_MINUTES = legacyPullPolicy().writerLeaseMin;

export const pullPolicyPath = (root = resolve(import.meta.dir, '../../..')): string => join(root, 'graphs', 'policies', 'work-pull.yaml');

const strings = (v: unknown, key: string): string[] => {
  if (!Array.isArray(v) || v.some((x) => typeof x !== 'string' || !x.trim())) throw new Error(`work-pull policy: ${key} must be a list of strings`);
  return v as string[];
};
const oneOf = <T extends string>(v: unknown, key: string, allowed: readonly T[]): T[] => {
  const list = strings(v, key);
  const bad = list.filter((x) => !(allowed as readonly string[]).includes(x));
  if (bad.length) throw new Error(`work-pull policy: ${key} has unknown ${bad.join(', ')} (allowed: ${allowed.join(' · ')})`);
  return list as T[];
};

export function parsePullPolicy(text: string): PullPolicy {
  const raw = parse(text) as Record<string, unknown> | null;
  if (!raw || typeof raw !== 'object') throw new Error('work-pull policy: not a mapping');
  const depths = raw.coordinator_depths;
  if (!Array.isArray(depths) || !depths.length || depths.some((d) => !Number.isInteger(d) || (d as number) < 1)) throw new Error('work-pull policy: coordinator_depths must be a list of ladder depths ≥ 1');
  const sizes = raw.roster as Record<string, unknown> | undefined;
  const size = (key: string) => {
    const n = sizes?.[key];
    if (typeof n !== 'number' || !Number.isSafeInteger(n)) throw Error('Invalid work-pull roster.' + key);
    return Math.max(0, n);
  };
  const roster = sizes && { main: size('main'), must: Math.min(size('main'), size('must')), reserve: size('reserve'), carryDays: sizes.carry_days === undefined ? 0 : size('carry_days') };
  const order = (raw.order ?? {}) as Record<string, unknown>;
  const writer = (raw.writer ?? {}) as Record<string, unknown>;
  const block = (raw.block ?? {}) as Record<string, unknown>;
  const door = (raw.door ?? {}) as Record<string, unknown>;
  const fall = (raw.fallthrough ?? {}) as Record<string, unknown>;
  const nextBoards = fall.next_boards ?? 0;
  if (typeof nextBoards !== 'number' || !Number.isInteger(nextBoards) || nextBoards < 0) throw new Error('work-pull policy: fallthrough.next_boards must be an integer ≥ 0');
  const lease = writer.lease_min;
  if (typeof lease !== 'number' || !Number.isFinite(lease) || lease <= 0) throw new Error('work-pull policy: writer.lease_min must be a number > 0');
  const grace = writer.absent_owner_grace_min ?? lease;
  if (typeof grace !== 'number' || !Number.isFinite(grace)) throw new Error('work-pull policy: invalid writer.absent_owner_grace_min');
  const prHold = door.open_pr_hold_min ?? lease;
  if (typeof prHold !== 'number' || !Number.isFinite(prHold) || prHold < 0) throw new Error('work-pull policy: door.open_pr_hold_min must be a number ≥ 0');
  const clockRaw = block.clock;
  let blockClock: BlockClock | null = null;
  if (clockRaw !== undefined && clockRaw !== null) {
    const c = clockRaw as Record<string, unknown>;
    const mins = ['answer_min', 'escalate_min', 'release_min'].map((k) => {
      const v = c[k];
      if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0) throw new Error(`work-pull policy: block.clock.${k} must be a number > 0`);
      return v;
    });
    const [answerMin, escalateMin, releaseMin] = mins as [number, number, number];
    if (!(answerMin <= escalateMin && escalateMin <= releaseMin)) throw new Error('work-pull policy: block.clock needs answer_min ≤ escalate_min ≤ release_min');
    const word = (k: string): string => { const v = c[k]; if (typeof v !== 'string' || !v.trim()) throw new Error(`work-pull policy: block.clock.${k} must be a seat/address`); return v.trim().toUpperCase(); };
    const rungs = Array.isArray(c.escalate_to) ? strings(c.escalate_to, 'block.clock.escalate_to').map((x) => x.trim().toUpperCase()) : [word('escalate_to')];
    if (!rungs.length) throw new Error('work-pull policy: block.clock.escalate_to needs at least one seat');
    blockClock = { answerMin, escalateMin, releaseMin, escalateTo: rungs[0]!, escalateLadder: rungs, sender: word('sender') };
  }
  const blockKinds = block.kinds === undefined ? [] : strings(block.kinds, 'block.kinds');
  const blockRefuseKinds = block.refuse_kinds === undefined ? [] : strings(block.refuse_kinds, 'block.refuse_kinds');
  const blockDefaultKind = block.default_kind === undefined ? 'question' : strings([block.default_kind], 'block.default_kind')[0]!;
  if (blockKinds.length && [...blockRefuseKinds, blockDefaultKind].some((k) => !blockKinds.includes(k))) throw new Error('work-pull policy: block.refuse_kinds and block.default_kind must be listed in block.kinds');
  if (blockRefuseKinds.includes(blockDefaultKind)) throw new Error('work-pull policy: block.default_kind cannot be a refused kind');
  const cap = block.open_blocks_per_hand ?? null;
  if (cap !== null && (typeof cap !== 'number' || !Number.isInteger(cap) || cap < 1)) throw new Error('work-pull policy: block.open_blocks_per_hand must be an integer ≥ 1');
  const reoffer = block.reoffer_after_reblock ?? true;
  if (typeof reoffer !== 'boolean') throw new Error('work-pull policy: block.reoffer_after_reblock must be true or false');
  const hold = raw.coordinator_hold_min ?? 0;
  if (typeof hold !== 'number' || !Number.isFinite(hold) || hold < 0) throw new Error('work-pull policy: coordinator_hold_min must be a number ≥ 0');
  const stimulus = raw.stimulus === undefined || raw.stimulus === null ? null : parseStimulusPolicy(raw.stimulus);
  const seconds = (section: Record<string, unknown>, key: string, fallbackMs: number, min: number): number => {
    const v = section[key];
    if (v === undefined) return fallbackMs;
    if (typeof v !== 'number' || !Number.isFinite(v) || v < min) throw new Error(`work-pull policy: ${key} must be a number ≥ ${min}`);
    return v * 1000;
  };
  const panesRaw = (raw.panes ?? {}) as Record<string, unknown>;
  const panesCache: PanesCachePolicy = { ttlMs: seconds(panesRaw, 'ttl_s', PANES_CACHE_DEFAULT.ttlMs, 0), maxStaleMs: seconds(panesRaw, 'max_stale_s', PANES_CACHE_DEFAULT.maxStaleMs, 0),
    refreshWaitMs: seconds(panesRaw, 'refresh_wait_s', PANES_CACHE_DEFAULT.refreshWaitMs!, 0) };
  if (panesCache.maxStaleMs < panesCache.ttlMs) throw new Error('work-pull policy: panes.max_stale_s must be ≥ panes.ttl_s');
  const knockRaw = (raw.knock ?? {}) as Record<string, unknown>;
  const intervalMs = seconds(knockRaw, 'interval_s', KNOCK_DEFAULT.intervalMs, 1);
  const knock: KnockPolicy = { intervalMs, emptyBackoffMaxMs: seconds(knockRaw, 'empty_backoff_max_s', intervalMs, 1) };
  if (knock.emptyBackoffMaxMs < knock.intervalMs) throw new Error('work-pull policy: knock.empty_backoff_max_s must be ≥ knock.interval_s');
  const markers = order.fixture_markers as Record<string, unknown> | undefined;
  const literals = (key: string) => [...new Set(strings(markers?.[key] ?? [], 'order.fixture_markers.' + key).map(s => s.trim()))];
  const ownership = parseOwnershipPolicy(raw.ownership);
  return {
    coordinatorDepths: depths as number[],
    ...(roster ? { roster } : {}),
    ...(markers ? { fixtureMarkers: { ids: literals('ids'), done: literals('done'), bareFileSuffixes: literals('bare_file_suffixes') } } : {}),
    priorities: strings(order.priorities, 'order.priorities'),
    reserveMarkers: order.reserve_markers === undefined ? [] : strings(order.reserve_markers, 'order.reserve_markers'),
    neverMarkers: order.never_markers === undefined ? [] : strings(order.never_markers, 'order.never_markers'),
    writerLeaseMin: lease,
    absentOwnerGraceMin: Math.max(1, Math.ceil(grace)),
    progress: oneOf(writer.progress, 'writer.progress', PROGRESS),
    blockResolve: oneOf(block.resolve_on, 'block.resolve_on', RESOLVE),
    doorPrHoldMin: prHold,
    fallthroughBoards: nextBoards,
    blockClock, blockKinds, blockRefuseKinds, blockDefaultKind, blockMaxOpenPerHand: cap as number | null, reofferAfterReblock: reoffer,
    stimulus, coordinatorHoldMin: hold, panesCache, knock, ...(ownership ? { ownership } : {}),
  };
}

export function loadPullPolicy(path = pullPolicyPath()): PullPolicy {
  if (!existsSync(path)) throw new Error(`work-pull policy missing: ${path}`);
  return parsePullPolicy(readFileSync(path, 'utf8'));
}

let cached: { policy: PullPolicy; source: 'yaml' | 'legacy'; error?: string } | undefined;
/** The live read (once per process): the shipped file, else the pre-policy board with the error named. */
export function livePullPolicy(): { policy: PullPolicy; source: 'yaml' | 'legacy'; error?: string } {
  if (cached) return cached;
  try { cached = { policy: loadPullPolicy(), source: 'yaml' }; } catch (error) { cached = { policy: legacyPullPolicy(), source: 'legacy', error: String(error).slice(0, 200) }; }
  return cached;
}
