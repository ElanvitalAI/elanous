// LAND-TRAIN-BUNDLE (0.4.5 P0 · 대표 12-04 05:57) — pure core of the land train: policy, car risk (predicted pass probability),
// car composition (the existing planTrain file-overlap planner ⊕ an adaptive size from Π p ≥ target), the red-train isolation
// planner (eject the riskiest car first · halve after max_ejects) and the run KPIs.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
// Policy = graphs/policies/land-train.yaml · graph = graphs/land/train.yaml.
import { parseStaleEvictPolicy, type StaleEvictPolicy } from './stale-evict.js';
import { FLEET_LEFT_KEY, SHARE_KEY, type SystemLands } from './system-share.js';
import { runtimeRoot } from '../../instance/cli-bin.js';
import { clampOpsNumber } from '../../kit/ops-values/reader.js';
import { parse } from 'yaml';

export interface FreshnessPolicy {
  maxBehind: number;
  /** GREEN-OUTLIVES-MAIN: a cheap-check GREEN older than this never carries. */
  maxGreenAgeMs: number;
  /** A GREEN younger than this carries although main gained a ratchet: the gates run beside it measures that ratchet on the new main. */
  newRatchetGreenMs?: number;
  gainedWaitMs?: number;
  /** DESK-GREEN-LANDS-ALONE: one PR whose desk GREEN is younger than this lands on that GREEN · 0 or absent = the shards measure it again */
  deskGreenLandsMs?: number;
  handGreenLandsMs?: number;
  /** ASK-FEW: the hand line's question asks for no more desk checks while this many wait */
  deskWaitingMax?: number;
  maxBaseAgeH: number;
  pretscBehind: number;
  pretscHosts: string;
  pretscTimeoutSec: number;
  /** SMART-RECEIPT §4.6 (대표 11-28 · 12-07 18:38): what a car merely `behind` / `age`-stale (no conflict) does — `refresh` = it rides:
   *  the train composes main ⊕ car itself, pre-tsc checks that merge, and the same receipt (same head · same own diff) stands ·
   *  `divert` = the old repair-lane diversion. A conflict always diverts (the smart-merge repair lane). */
  staleAction: 'refresh' | 'divert';
  /** STALE-KEEPER (SMART-RECEIPT §4.6 a · 대표 12-08 16:4x «헤드는 언제든 낡는다»): freshness = main commits since the car's base that
   *  touched the car's OWN files — not the whole behind count (400 behind with 0 touches is fresh). A car past this many touching
   *  commits is stale (`behind` → refresh / pre-tsc) · at or under = fresh whatever its behind / age · absent (`touch_commits` omitted)
   *  or an unmeasured touch count (files unknown) = the old behind / age axis. */
  touchCommits?: number;
  /** TRAIN-PRETSC-HOST-FIT (12-08 20:39): pre-tsc host fitness ⊕ bench ⊕ re-pick from the train ledger's measured attempts
   *  (src/land-graph/train/pretsc-fit.ts) · absent = the old pick (capacity ⊕ RAM order · the car held on a timeout). */
  pretscHostFit?: import('./pretsc-fit.js').PretscHostFitPolicy;
}

export interface LandDecidePolicy {
  mode: 'fanout' | 'inline';
  jobKind: string;
  excludeHq: boolean;
  excludeFleet: boolean;
  excludeRoles: string[];
  p0Pattern: RegExp;
  priorityMode: 'p0-first';
  leverage?: ReturnType<typeof parseLeverage>;
  failRetries: number;
  budgetScope: 'distribute-and-collect';
}

export interface LandTrainPolicy {
  mergeBundle?: number;
  mergeRides?: number;
  mergeSpacingSec?: number;
  urgentFirst?: { on: boolean; boardWithinMin: number; compareMin: number };
  /** Percent of PR numbers the system lands (system-share.ts). */
  systemSharePct: number;
  proofOnly?: { on: boolean; extra: RegExp; exemptKinds: string[]; exemptIds: RegExp };
  /** The kinds of change the system may land inside its share (absent = the policy has no list and nothing is landed). */
  systemLands?: SystemLands;
  /** LAND-HAND-SYSTEM-COMPARE: percent of hand GREEN verdicts the system re-checks (hand-compare.ts) · absent = only hand REDs. */
  handCompareSamplePct?: number;
  individual?: { stallMs: number; recoveryMs: number; trainOnly: RegExp; /** two PRs that share no file and whose overlap could not be read leave together */ unreadRides?: boolean; /** CLASH-BEFORE-BOARDING: how many clashing PRs stand in repair at once, and for how long one counts */ clashRepairs?: { open: number; hours: number } };
  destructiveMigration?: RegExp;
  /** During a pinned release cut, only these paths gain a pre-land review requirement. */
  releaseCriticalPaths?: RegExp[];
  /** The longest a cut that is not there yet makes them wait. */ cutHoldMaxMs?: number;
  freshness: FreshnessPolicy;
  /** TRAIN-BATCH-COMPOSE (12-08 18:55 실측: 12h compose 137 중 1칸 96 · 70%): `minCars` = when at least `minCarsBacklog` free cars wait,
   *  a train takes up to this many cars even past Π p < targetGreen (prefix isolation lands the longest GREEN prefix of a red train) ·
   *  `soloBelow` = a car whose own p is below this never shares a train · absent = 1 / Infinity / 0 (the old Π-only rule). */
  train: { maxCars: number; targetGreen: number; receiptMaxAgeMin: number; minCars?: number; minCarsBacklog?: number; soloBelow?: number;
    /** TRAIN-PASSED-OVER-GOES-FIRST: a PR put back this often for a shared file goes first and keeps its files free. Absent = off. */ passedOverMax?: number;
    /** TRAIN-WAKES-WHILE-IT-PICKS: this many PRs whose check just ended board before one of the others does. Absent = no turn of their own. */ wokenInARow?: number;
    /** FRESH-GREEN-FIRST: so many of the PRs that turned GREEN last are looked at before one of the oldest. Absent or 0 = in the order of the queue. */ freshFirst?: number };
  risk: { baseGreen: number; floor: number; ceil: number; per100ChangedLines: number; hubTouch: number; perPriorRefusal: number; perPathRefusal: number; hubPaths: string[]; hubSuffixes: string[] };
  /** TRAIN-BUNDLE-FIRST: `prefix` = a red train of ≥ prefixMinCars checks its prefixes N/2, N/4 … 1 at once on pool hosts and lands
   *  the longest GREEN prefix · `split` = the v1 eject / halves search only. */
  isolate: { maxEjects: number; mode?: 'prefix' | 'split'; prefixMinCars?: number };
  check: { tscHosts: string; timeoutSec: number; killGraceSec?: number; shards: ShardKind[]; spotHosts: string[]; /** runtime only — hosts the train manager moved placement off (train-situations.yaml) */ avoidHosts: string[];
    /** TRAIN-BUNDLE-FIRST: a red shard whose output matches one of these is a host / infra fact → unmeasured (re-hosted), never red */
    infraRed?: RegExp[];
    /** a red shard on a host whose last N shards of that kind were all red is confirmed on another host before it counts (0 = off) */
    hostRedStreak?: number;
    /** an unmeasured train keeps its cars together and is checked again this many times (other hosts) before they go back */
    unmeasuredKeepBundle?: number;
    /** a solo car re-checked after a red (classify-red retry · «cannot tell» hold) runs on the next pool hosts, not the ones that failed it */
    recheckNextHosts?: boolean;
    /** the fast check runs its types in a shard of their own, beside the tests, the build and the ratchets */ typesApart?: boolean;
    /** a check without a result does not hold a car (row `train.unmeasured-lands`) */ unmeasuredLands?: boolean;
    /** TRAIN-POISON-CAR-STOP (a): the N-th solo red of one head sharing a failing test with its last flaky hold = culprit (0/absent = off) */
    poisonAfterSameRed?: number;
    /** TRAIN-POISON-CAR-STOP ③: a car whose same head was held as a flaky suspect rides alone (never in a bundle) */
    suspectRidesAlone?: boolean;
    /** SHARD-HOST-COLD-BENCH: a host whose last `after` attempts of a shard kind (any cars) inside `windowMin` all came back
     *  unmeasured takes no shard of that kind until the window passes (check.host_unmeasured_bench · absent = off). */
    hostUnmeasuredBench?: { after: number; windowMin: number; /** a host whose slots were only all taken · absent = windowMin */ slotFullMin?: number } };
  /** TRAIN-VERIFY-RECEIPT-TRANSIENT: a receipt re-verify whose PR / head read failed (transient) is read again this many times, this
   *  many seconds apart, before the car goes back · absent = 0 (the old one-read rule). */
  verify?: { readRetries: number; readRetrySec: number; outageMinPrs?: number; /** minutes one train waits in all while GitHub answers nobody */ readPauseMaxMin?: number };
  /** TRAIN-BUNDLE-FIRST KPI (fed kpi line): cars per landing train ≥ this is the target. */
  kpi?: { carsPerLandingMin: number; flowMinTakes?: number };
  /** LAND-DECIDE-FANOUT: PR-level fact gathering on gate-desk (excluding fleet & HQ) + pure decide reduce in HQ tick. */
  decide?: LandDecidePolicy;
  /** DIRECT-LAND-GRAPH-UNIFY: `reguardMax` = guard re-runs after «main moved on this PR's files» (graphs/ops/direct-land.yaml merge node's
   *  in-lock recheck · its loop nodes' max_visits must exceed it — test-pinned). The caller-side switches arrive with B1/B2. */
  land?: { reguardMax: number };
  /** Queue intake (`eln land train serve`): trains in flight at once (disjoint files) · PRs read per pick · idle wait. */
  intake: { opPostLand?: boolean; /** seconds a pick waits for the reading of new receipts · 0 = to its end */ pickWaitsIntakeSec?: number; workers: number; window: number; idleSec: number; greenReadmitCap?: number; /** GREEN-ORPHAN-LOOKBACK: hours an orphan sweep reads back */ greenOrphanLookbackH?: number; /** GREEN-ORPHAN-LOOKBACK: out-of-window receipts read per sweep */ greenOrphanPerSweep?: number; /** a held car waits this long before it is tried again (same head) */ holdBackoffSec: number; /** transport holds in a row before a human card */ cardAfterHolds: number; /** parked needs-merge cars in the smart-merge graph at once */ repairWorkers: number; /** ELAN-HSC-POOL: the repair edge's body — stem (pool plan first) · cold */ repairBody: 'stem' | 'cold'; /** TRAIN-SERVE-STALL-WATCHDOG: no tick progress this long with no train in flight = a stuck await → requeue ⊕ exit 75 · absent/0 = off */ stallSec?: number; /** TRAIN-SERVE-RUN-DEADLINE: hard wall-clock deadline for a plain (non-drill) train run — a drill run arms its own (drillDrainMs), a plain one had none, so one never-settling await held busyFiles forever (FAIL-STRUCT-3298) · the abort returns the run through the body's signal gates and the run-end finally releases every held file · absent/0 = off */ runDeadlineSec?: number; /** TRAIN-STALE-PR-EVICT: old PRs refused for the same cause N× leave the queue → BRD disposition · absent = off */ staleEvict?: StaleEvictPolicy; /** TRAIN-CAR-LEFT-FREES-FILES: a car with its outcome frees its files before its run ends · false/absent = run-end release */ releaseLeftCars?: boolean; /** TRAIN-BOARD-REVIEW-GATE-FIRST: a car whose head still needs a clearing review (admission lane 'review') never boards — it parks until the review clears · false/absent = it boards and the review races the bundle check */ boardReviewClearedOnly?: boolean; /** TRAIN-SERVE-LOOP-STARVE: where the serve resolves queue PRs — child = `land train resolve` process (the event loop stays free) · absent = inline */ resolve?: { mode: 'child' | 'inline'; timeoutSec: number; /** children that read one window side by side */ parts?: number } };
  /** Car classes (adaptive train size): scene/test-only cars ride long trains without the isolation stage · hub cars ride alone. */
  classes: { scene: { maxCars: number; pattern: RegExp; skipIsolation: boolean; baseGreen: number; /** TRAIN-BATCH-COMPOSE: a scene-led train takes
   *  a normal car and becomes a normal train (normal cap · isolation on) instead of deferring it (`class`) · absent = false */ ridesWithNormal?: boolean };
    hub: { maxCars: number; pattern: RegExp } };
}

/** The shards of one combined check (v2 map-reduce · policy check.shards). */
/** `gates` = focused tests, build smoke and fast ratchets of the fast lane without the types; it is not a shard of the policy list. */
export type ShardKind = 'ratchet' | 'tsc' | 'isolation' | 'gates';
const SHARD_KINDS: readonly ShardKind[] = ['ratchet', 'tsc', 'isolation'];

const need = (v: unknown, at: string, min = 0): number => {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < min) throw new Error(`land-train policy: ${at} must be a number ≥ ${min}`);
  return v;
};
const list = (v: unknown, at: string): string[] => {
  if (!Array.isArray(v) || v.some((x) => typeof x !== 'string')) throw new Error(`land-train policy: ${at} must be a list of strings`);
  return v as string[];
};

const regex = (v: unknown, at: string): RegExp => {
  if (typeof v !== 'string' || !v) throw new Error(`land-train policy: ${at} must be a regular expression string`);
  try { return new RegExp(v); } catch { throw new Error(`land-train policy: ${at} is not a valid regular expression`); }
};

function repairBody(v: unknown): 'stem' | 'cold' {
  // omitted = stem on purpose: the plan only records (elan.stem.*) and a plan failure falls back to the cold child (elan.stem.plan-error)
  if (v === undefined || v === 'stem') return 'stem';
  if (v === 'cold') return 'cold';
  throw new Error('land-train policy: intake.repair_body must be stem or cold');
}

function staleAction(v: unknown): 'refresh' | 'divert' {
  if (v === undefined) return 'refresh'; // omitted = the 대표 11-28 rule (same own diff = receipt stands) · only an explicit divert opts out
  if (v === 'refresh' || v === 'divert') return v;
  throw new Error('land-train policy: freshness.stale_action must be refresh or divert');
}

function regexCi(v: unknown, at: string): RegExp {
  if (typeof v !== 'string' || !v) throw new Error(`land-train policy: ${at} must be a regular expression string`);
  try { return new RegExp(v, 'iu'); } catch { throw new Error(`land-train policy: ${at} is not a valid regular expression`); }
}

function parseLeverage(raw: unknown) {
  const d = raw as Record<string, unknown>;
  const weight = (key: string) => Math.min(Number.MAX_SAFE_INTEGER, Math.max(0, need(d?.[key], 'leverage.' + key, -Infinity)));
  return { unblock: weight('unblock'), capacity: weight('capacity'), must: weight('must'), hetero: weight('hetero'),
    small: weight('small'), staleConflict: weight('stale_conflict'),
    capacityPath: regexCi(d.capacity_path, 'leverage.capacity_path'), heteroCell: regexCi(d.hetero_cell, 'leverage.hetero_cell') };
}

function parseDecidePolicy(raw: unknown): LandDecidePolicy {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('land-train policy: decide must be a mapping');
  const d = raw as Record<string, unknown>;
  const mode = d.mode === 'fanout' || d.mode === 'inline' ? d.mode : (() => { throw new Error('land-train policy: decide.mode must be fanout or inline'); })();
  if (typeof d.job_kind !== 'string' || !d.job_kind.trim()) throw new Error('land-train policy: decide.job_kind required');
  if (typeof d.exclude_hq !== 'boolean') throw new Error('land-train policy: decide.exclude_hq must be true or false');
  if (typeof d.exclude_fleet !== 'boolean') throw new Error('land-train policy: decide.exclude_fleet must be true or false');
  const priorityMode = d.priority_mode === 'p0-first' ? 'p0-first' : (() => { throw new Error('land-train policy: decide.priority_mode must be p0-first'); })();
  const budgetScope = d.budget_scope === 'distribute-and-collect' ? 'distribute-and-collect' : (() => { throw new Error('land-train policy: decide.budget_scope must be distribute-and-collect'); })();
  const failRetries = need(d.fail_retries, 'decide.fail_retries', 0);
  if (!Number.isInteger(failRetries)) throw new Error('land-train policy: decide.fail_retries must be a whole number');
  return {
    mode,
    jobKind: d.job_kind.trim(),
    excludeHq: d.exclude_hq,
    excludeFleet: d.exclude_fleet,
    excludeRoles: list(d.exclude_roles, 'decide.exclude_roles'),
    p0Pattern: regexCi(d.p0_pattern, 'decide.p0_pattern'),
    priorityMode,
    ...(d.leverage === undefined ? {} : { leverage: parseLeverage(d.leverage) }),
    failRetries,
    budgetScope,
  };
}

function pretscHostFitOf(v: unknown): NonNullable<FreshnessPolicy['pretscHostFit']> {
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error('land-train policy: freshness.pretsc_host_fit must be a mapping');
  const o = v as Record<string, unknown>;
  const int = (k: string, min: number): number => {
    const n = need(o[k], 'freshness.pretsc_host_fit.' + k, min);
    if (!Number.isInteger(n)) throw new Error(`land-train policy: freshness.pretsc_host_fit.${k} must be an integer`);
    return n;
  };
  const fitRatio = need(o.fit_ratio, 'freshness.pretsc_host_fit.fit_ratio');
  if (fitRatio <= 0 || fitRatio > 1) throw new Error('land-train policy: freshness.pretsc_host_fit.fit_ratio must be in (0, 1]');
  return { windowMin: int('window_min', 1), minSamples: int('min_samples', 1), fitRatio, benchAfter: int('bench_after', 0), benchMin: int('bench_min', 1), repick: int('repick', 0),
    ...(o.per_host === undefined ? {} : { perHost: int('per_host', 1), waitPollSec: int('wait_poll_sec', 1) }) };
}

export function parseLandTrainPolicy(source: string): LandTrainPolicy {
  const d = parse(source) as Record<string, any> | null;
  if (!d || d.schema !== 1) throw new Error('land-train policy: schema 1 required');
  if (d.imports !== undefined) {
    if (!Array.isArray(d.imports)) throw new Error('land-train policy: imports must be a list');
    const directory = join(runtimeRoot(), 'graphs', 'policies');
    for (const file of d.imports) {
      if (typeof file !== 'string' || !/^land-train-[a-z0-9-]+\.yaml$/u.test(file)) {
        throw new Error('land-train policy: invalid module filename');
      }
      const fragment: unknown = parse(readFileSync(join(directory, file), 'utf8'));
      if (!fragment || typeof fragment !== 'object' || Array.isArray(fragment) || Object.keys(fragment).length === 0) {
        throw new Error(`land-train policy: ${file} must contain a mapping`);
      }
      for (const [key, value] of Object.entries(fragment)) {
        if (key in d) throw new Error(`land-train policy: duplicate key ${key} in ${file}`);
        d[key] = value;
      }
    }
  }
  const f = d.freshness;
  if (!f || typeof f !== 'object' || Array.isArray(f)) throw new Error('land-train policy: freshness block required');
  if (typeof f.pretsc_hosts !== 'string') throw new Error('land-train policy: freshness.pretsc_hosts must be a string');
  const bounded = (value: unknown, key: string, min = 0, max = Number.MAX_SAFE_INTEGER): number =>
    Math.min(max, Math.max(min, need(value, 'freshness.' + key, -Infinity)));
  const maxBehind = Math.floor(bounded(f.max_behind, 'max_behind'));
  const p: LandTrainPolicy = {
    systemSharePct: clampOpsNumber(SHARE_KEY, need(d.system_share_pct ?? 0, 'system_share_pct', 0)),
    ...(d.proof_only && { proofOnly: {
      on: clampOpsNumber('land-train.yaml#proof_only.on', need(d.proof_only.on, 'proof_only.on', 0)) > 0,
      extra: regexCi(d.proof_only.extra_tests, 'proof_only.extra_tests'),
      exemptKinds: list(d.proof_only.exempt_kinds, 'proof_only.exempt_kinds'),
      exemptIds: regexCi(d.proof_only.exempt_ids, 'proof_only.exempt_ids'),
    } }),
    mergeBundle: clampOpsNumber('land-train.yaml#merge_bundle', d.merge_bundle ?? 0),
    mergeRides: clampOpsNumber('land-train.yaml#merge_rides', d.merge_rides ?? 1),
    mergeSpacingSec: clampOpsNumber('land-train.yaml#merge_spacing_sec', d.merge_spacing_sec ?? 15),
    ...(d.urgent_first === undefined ? {} : { urgentFirst: {
      on: clampOpsNumber('land-train.yaml#urgent_first.on', need(d.urgent_first.on, 'urgent_first.on')) > 0,
      boardWithinMin: clampOpsNumber('land-train.yaml#urgent_first.board_within_min', need(d.urgent_first.board_within_min, 'urgent_first.board_within_min', 1)),
      compareMin: clampOpsNumber('land-train.yaml#urgent_first.compare_min', need(d.urgent_first.compare_min, 'urgent_first.compare_min', 1)),
    } }),
    ...(d.system_lands && { systemLands: {
      kinds: Object.entries(d.system_lands.kinds ?? {}).map(([name, path]) => [name, regexCi(path, `system_lands.kinds.${name}`)] as [string, RegExp]),
      named: String(d.system_lands.named ?? 'none').split(/[\s,]+/).filter(Boolean),
      ...(d.system_lands.hand_back_min === undefined ? {} : { handBackMin: clampOpsNumber('land-train.yaml#system_lands.hand_back_min', need(d.system_lands.hand_back_min, 'system_lands.hand_back_min', 0)) }),
      ...(d.system_lands.warn_left_pct === undefined ? {} : { warnLeftPct: clampOpsNumber('land-train.yaml#system_lands.warn_left_pct', need(d.system_lands.warn_left_pct, 'system_lands.warn_left_pct', 0)) }),
      left: clampOpsNumber('land-train.yaml#system_lands.left', need(d.system_lands.left ?? 0, 'system_lands.left', 0)),
      ...(d.system_lands.read && clampOpsNumber('land-train.yaml#system_lands.read.on', need(d.system_lands.read.on ?? 0, 'system_lands.read.on', 0)) > 0 && { read: {
        keeps: (d.system_lands.read.keeps ?? []).map((path: string, i: number) => regexCi(path, `system_lands.read.keeps.${i}`)) } }),
      ...(d.system_lands.reviewed && clampOpsNumber('land-train.yaml#system_lands.reviewed.on', need(d.system_lands.reviewed.on ?? 0, 'system_lands.reviewed.on', 0)) > 0 && { reviewed: {
        paths: regexCi(d.system_lands.reviewed.paths, 'system_lands.reviewed.paths'), keeps: regexCi(d.system_lands.reviewed.keeps, 'system_lands.reviewed.keeps') } }),
      ...(d.system_lands.fleet && { fleet: {
        kinds: String(d.system_lands.fleet.kinds ?? 'none').split(/[\s,]+/).filter(Boolean),
        open: clampOpsNumber(FLEET_LEFT_KEY, need(d.system_lands.fleet.left ?? 0, 'system_lands.fleet.left', 0)), left: 0, // the reader counts what is left
      } }),
    } }),
    ...(d.hand_compare_sample_pct !== undefined && { handCompareSamplePct: clampOpsNumber('land-train.yaml#hand_compare_sample_pct', need(d.hand_compare_sample_pct, 'hand_compare_sample_pct', 0)) }),
    ...(d.individual && { individual: {
      stallMs: clampOpsNumber('land-train.yaml#individual.stall_min', d.individual.stall_min) * 60_000,
      recoveryMs: clampOpsNumber('land-train.yaml#individual.recovery_min', d.individual.recovery_min) * 60_000,
      trainOnly: regexCi(d.individual.train_only, 'individual.train_only'),
      ...(d.individual.clash_repairs === undefined ? {} : { clashRepairs: { open: clampOpsNumber('land-train.yaml#individual.clash_repairs', d.individual.clash_repairs),
        hours: clampOpsNumber('land-train.yaml#individual.clash_repair_hours', d.individual.clash_repair_hours) } }),
      unreadRides: d.individual.unread_rides === true,
    } }),
    ...(d.land?.destructive_migration === undefined ? {} : { destructiveMigration: regexCi(d.land.destructive_migration, 'land.destructive_migration') }),
    ...(d.land?.release_critical_paths === undefined ? {} : { releaseCriticalPaths:
      list(d.land.release_critical_paths, 'land.release_critical_paths').map(path => regexCi(path, 'land.release_critical_paths')) }),
    ...(d.land?.cut_hold_max_min === undefined ? {} : { cutHoldMaxMs: need(d.land.cut_hold_max_min, 'land.cut_hold_max_min', 0) * 60_000 }),
    freshness: {
      maxGreenAgeMs: clampOpsNumber('land-train.yaml#freshness.max_green_age_min', need(f.max_green_age_min ?? 360, 'freshness.max_green_age_min')) * 60_000,
      ...(f.new_ratchet_green_min === undefined ? {} : { newRatchetGreenMs: clampOpsNumber('land-train.yaml#freshness.new_ratchet_green_min', need(f.new_ratchet_green_min, 'freshness.new_ratchet_green_min', 0)) * 60_000 }),
      ...(f.gained_wait_min === undefined ? {} : { gainedWaitMs: clampOpsNumber('land-train.yaml#freshness.gained_wait_min', need(f.gained_wait_min, 'freshness.gained_wait_min', 0)) * 60_000 }),
      ...(f.desk_waiting_max === undefined ? {} : { deskWaitingMax: clampOpsNumber('land-train.yaml#freshness.desk_waiting_max', need(f.desk_waiting_max, 'freshness.desk_waiting_max', 0)) }),
      ...(f.hand_green_lands_min === undefined ? {} : { handGreenLandsMs: clampOpsNumber('land-train.yaml#freshness.hand_green_lands_min', need(f.hand_green_lands_min, 'freshness.hand_green_lands_min', 0)) * 60_000 }),
      ...(f.desk_green_lands_min === undefined ? {} : { deskGreenLandsMs: clampOpsNumber('land-train.yaml#freshness.desk_green_lands_min', need(f.desk_green_lands_min, 'freshness.desk_green_lands_min', 0)) * 60_000 }),
      maxBehind,
      maxBaseAgeH: bounded(f.max_base_age_h, 'max_base_age_h'),
      pretscBehind: Math.floor(bounded(f.pretsc_behind, 'pretsc_behind', 0, maxBehind)),
      pretscHosts: f.pretsc_hosts.trim(),
      pretscTimeoutSec: Math.floor(bounded(f.pretsc_timeout_sec, 'pretsc_timeout_sec', 1)),
      staleAction: staleAction(f.stale_action),
      ...(f.touch_commits === undefined ? {} : { touchCommits: Math.floor(bounded(f.touch_commits, 'touch_commits')) }),
      ...(f.pretsc_host_fit === undefined ? {} : { pretscHostFit: pretscHostFitOf(f.pretsc_host_fit) }),
    },
    train: { maxCars: need(d.train?.max_cars, 'train.max_cars', 1), targetGreen: need(d.train?.target_green, 'train.target_green'), receiptMaxAgeMin: need(d.train?.receipt_max_age_min, 'train.receipt_max_age_min', 1),
      ...(d.train?.min_cars === undefined ? {} : { minCars: need(d.train.min_cars, 'train.min_cars', 1) }),
      ...(d.train?.min_cars_backlog === undefined ? {} : { minCarsBacklog: need(d.train.min_cars_backlog, 'train.min_cars_backlog', 1) }),
      ...(d.train?.solo_below === undefined ? {} : { soloBelow: need(d.train.solo_below, 'train.solo_below') }),
      ...(d.train?.passed_over_max === undefined || d.train.passed_over_max === 'none' ? {} : { passedOverMax: need(d.train.passed_over_max, 'train.passed_over_max', 1) }),
      ...(d.train?.woken_in_a_row === undefined ? {} : { wokenInARow: need(d.train.woken_in_a_row, 'train.woken_in_a_row', 1) }),
      ...(d.train?.fresh_first === undefined ? {} : { freshFirst: clampOpsNumber('land-train.yaml#train.fresh_first', d.train.fresh_first) }) },
    risk: {
      baseGreen: need(d.risk?.base_green, 'risk.base_green'), floor: need(d.risk?.floor, 'risk.floor'), ceil: need(d.risk?.ceil, 'risk.ceil'),
      per100ChangedLines: need(d.risk?.per_100_changed_lines, 'risk.per_100_changed_lines'), hubTouch: need(d.risk?.hub_touch, 'risk.hub_touch'),
      perPriorRefusal: need(d.risk?.per_prior_refusal, 'risk.per_prior_refusal'), perPathRefusal: need(d.risk?.per_path_refusal, 'risk.per_path_refusal'), hubPaths: list(d.risk?.hub_paths, 'risk.hub_paths'), hubSuffixes: list(d.risk?.hub_suffixes, 'risk.hub_suffixes'),
    },
    isolate: { maxEjects: need(d.isolate?.max_ejects, 'isolate.max_ejects'),
      mode: d.isolate?.mode === undefined || d.isolate?.mode === 'split' ? 'split' : d.isolate?.mode === 'prefix' ? 'prefix' : (() => { throw new Error('land-train policy: isolate.mode must be prefix or split'); })(),
      prefixMinCars: d.isolate?.prefix_min_cars === undefined ? 3 : need(d.isolate?.prefix_min_cars, 'isolate.prefix_min_cars', 2) },
    intake: { opPostLand: d.intake?.op_post_land === true,
      workers: need(d.intake?.workers, 'intake.workers', 1), window: need(d.intake?.window, 'intake.window', 1), idleSec: need(d.intake?.idle_sec, 'intake.idle_sec', 1),
      holdBackoffSec: need(d.intake?.hold_backoff_sec, 'intake.hold_backoff_sec', 1), cardAfterHolds: need(d.intake?.card_after_holds, 'intake.card_after_holds', 1),
      ...(d.intake?.green_readmit_cap === undefined ? {} : { greenReadmitCap: need(d.intake.green_readmit_cap, 'intake.green_readmit_cap', 1) }),
      ...(d.intake?.green_orphan_lookback_h === undefined ? {} : { greenOrphanLookbackH: need(d.intake.green_orphan_lookback_h, 'intake.green_orphan_lookback_h', 1) }),
      ...(d.intake?.green_orphan_per_sweep === undefined ? {} : { greenOrphanPerSweep: need(d.intake.green_orphan_per_sweep, 'intake.green_orphan_per_sweep', 1) }),
      repairWorkers: d.intake?.repair_workers === undefined ? 2 : need(d.intake?.repair_workers, 'intake.repair_workers', 0),
      repairBody: repairBody(d.intake?.repair_body),
      ...(d.intake?.stall_sec === undefined || d.intake.stall_sec === 0 ? {} : { stallSec: need(d.intake.stall_sec, 'intake.stall_sec', 1) }),
      ...(d.intake?.pick_waits_intake_sec === undefined ? {} : { pickWaitsIntakeSec: clampOpsNumber('land-train.yaml#intake.pick_waits_intake_sec', need(d.intake.pick_waits_intake_sec, 'intake.pick_waits_intake_sec', 0)) }),
      ...(d.intake?.run_deadline_sec === undefined || d.intake.run_deadline_sec === 0 ? {} : { runDeadlineSec: need(d.intake.run_deadline_sec, 'intake.run_deadline_sec', 1) }),
      ...(d.intake?.release_left_cars === true ? { releaseLeftCars: true } : {}),
      ...(d.intake?.board_review_cleared_only === true ? { boardReviewClearedOnly: true } : {}),
      ...(d.intake?.resolve === undefined ? {} : { resolve: {
        mode: d.intake.resolve.mode === 'child' ? 'child' as const : d.intake.resolve.mode === 'inline' ? 'inline' as const : (() => { throw new Error('land-train policy: intake.resolve.mode must be child or inline'); })(),
        timeoutSec: need(d.intake.resolve.timeout_sec, 'intake.resolve.timeout_sec', 1), ...(d.intake.resolve.parts === undefined ? {} : { parts: need(d.intake.resolve.parts, 'intake.resolve.parts', 1) }) } }),
      ...(d.intake?.stale_evict === undefined ? {} : { staleEvict: parseStaleEvictPolicy(d.intake.stale_evict) }) },
    check: { tscHosts: typeof d.check?.tsc_hosts === 'string' ? d.check.tsc_hosts : '', timeoutSec: need(d.check?.timeout_sec, 'check.timeout_sec', 1),
      ...(d.check?.kill_grace_sec === undefined ? {} : { killGraceSec: need(d.check.kill_grace_sec, 'check.kill_grace_sec', 1) }),
      shards: list(d.check?.shards, 'check.shards').map((k) => { if (!SHARD_KINDS.includes(k as ShardKind)) throw new Error(`land-train policy: check.shards: unknown shard ${k}`); return k as ShardKind; }),
      spotHosts: (typeof d.check?.spot_hosts === 'string' ? d.check.spot_hosts : '').split(/\s+/).filter(Boolean), avoidHosts: [],
      infraRed: (d.check?.infra_red === undefined ? [] : list(d.check?.infra_red, 'check.infra_red')).map((x, i) => regex(x, `check.infra_red[${i}]`)),
      hostRedStreak: d.check?.host_red_streak === undefined ? 0 : need(d.check?.host_red_streak, 'check.host_red_streak'),
      unmeasuredKeepBundle: d.check?.unmeasured_keep_bundle === undefined ? 0 : need(d.check?.unmeasured_keep_bundle, 'check.unmeasured_keep_bundle'),
      recheckNextHosts: d.check?.recheck_next_hosts === true,
      typesApart: d.check?.types_apart === true,
      unmeasuredLands: d.check?.unmeasured_lands === true,
      poisonAfterSameRed: d.check?.poison_after_same_red === undefined ? 0 : need(d.check.poison_after_same_red, 'check.poison_after_same_red'),
      suspectRidesAlone: d.check?.suspect_rides_alone === true,
      ...(d.check?.host_unmeasured_bench === undefined ? {} : { hostUnmeasuredBench: {
        after: need(d.check.host_unmeasured_bench?.after, 'check.host_unmeasured_bench.after', 1),
        windowMin: need(d.check.host_unmeasured_bench?.window_min, 'check.host_unmeasured_bench.window_min', 1),
        ...(d.check.host_unmeasured_bench?.slot_full_min === undefined ? {} : { slotFullMin: need(d.check.host_unmeasured_bench.slot_full_min, 'check.host_unmeasured_bench.slot_full_min', 1) }) } }) },
    ...(d.verify === undefined ? {} : { verify: { readRetries: need(d.verify?.read_retries, 'verify.read_retries'), readRetrySec: need(d.verify?.read_retry_sec, 'verify.read_retry_sec'), ...(d.verify?.outage_min_prs === undefined ? {} : { outageMinPrs: need(d.verify.outage_min_prs, 'verify.outage_min_prs') }), ...(d.verify?.read_pause_max_min === undefined ? {} : { readPauseMaxMin: need(d.verify.read_pause_max_min, 'verify.read_pause_max_min', 0) }) } }),
    // no target in the policy = no target named (the fed kpi line prints «?»), never an invented 1
    ...(d.kpi?.cars_per_landing_min === undefined ? {} : { kpi: {
      carsPerLandingMin: need(d.kpi.cars_per_landing_min, 'kpi.cars_per_landing_min', 1),
      ...(Number.isFinite(d.kpi.flow_min_takes) ? { flowMinTakes: Math.max(1, Math.floor(d.kpi.flow_min_takes)) } : {}),
    } }),
    ...(d.decide === undefined ? {} : { decide: parseDecidePolicy(d.decide) }),
    ...(d.land === undefined ? {} : { land: { reguardMax: need(d.land?.reguard_max, 'land.reguard_max', 0) } }),
    classes: {
      scene: { maxCars: need(d.classes?.scene?.max_cars, 'classes.scene.max_cars', 1), pattern: regex(d.classes?.scene?.pattern, 'classes.scene.pattern'), skipIsolation: d.classes?.scene?.skip_isolation === true,
        baseGreen: need(d.classes?.scene?.base_green, 'classes.scene.base_green'), ridesWithNormal: d.classes?.scene?.rides_with_normal === true },
      hub: { maxCars: need(d.classes?.hub?.max_cars, 'classes.hub.max_cars', 1), pattern: regex(d.classes?.hub?.pattern, 'classes.hub.pattern') },
    },
  };
  if ((p.train.soloBelow ?? 0) > 1) throw new Error('land-train policy: train.solo_below must be within [0,1]');
  if (p.train.targetGreen > 1 || p.risk.floor > p.risk.ceil || p.risk.ceil > 1) throw new Error('land-train policy: probabilities must be within [0,1] and floor ≤ ceil');
  if (![p.train.maxCars, p.train.minCars ?? 1, p.train.minCarsBacklog ?? 1, p.isolate.maxEjects, p.isolate.prefixMinCars ?? 3, p.check.hostRedStreak ?? 0, p.check.unmeasuredKeepBundle ?? 0, p.verify?.readRetries ?? 0, p.classes.scene.maxCars, p.classes.hub.maxCars].every(Number.isInteger)) throw new Error('land-train policy: max_cars and max_ejects are integers');
  return p;
}
