// LAND-TRAIN-BUNDLE (0.4.5 P0 · 대표 12-04 05:57) — pure core of the land train: policy, car risk (predicted pass probability),
// car composition (the existing planTrain file-overlap planner ⊕ an adaptive size from Π p ≥ target), the red-train isolation
// planner (eject the riskiest car first · halve after max_ejects) and the run KPIs. No IO — ports live in body.ts / live.ts.
// Policy = graphs/policies/land-train.yaml · graph = graphs/land/train.yaml.
import { parse } from 'yaml';
import { planTrain, type TrainCandidate } from '../../self-implement/merge-train.js';

export interface LandTrainPolicy {
  train: { maxCars: number; targetGreen: number; receiptMaxAgeMin: number };
  risk: { baseGreen: number; floor: number; ceil: number; per100ChangedLines: number; hubTouch: number; perPriorRefusal: number; perPathRefusal: number; hubPaths: string[]; hubSuffixes: string[] };
  isolate: { maxEjects: number };
  check: { tscHosts: string; timeoutSec: number; shards: ShardKind[]; spotHosts: string[]; /** runtime only — hosts the train manager moved placement off (train-situations.yaml) */ avoidHosts: string[] };
  /** Queue intake (`eln land train serve`): trains in flight at once (disjoint files) · PRs read per pick · idle wait. */
  intake: { workers: number; window: number; idleSec: number; /** a held car waits this long before it is tried again (same head) */ holdBackoffSec: number; /** transport holds in a row before a human card */ cardAfterHolds: number; /** parked needs-merge cars in the smart-merge graph at once */ repairWorkers: number };
  /** Car classes (adaptive train size): scene/test-only cars ride long trains without the isolation stage · hub cars ride alone. */
  classes: { scene: { maxCars: number; pattern: RegExp; skipIsolation: boolean; baseGreen: number }; hub: { maxCars: number; pattern: RegExp } };
}

export type CarClass = 'scene' | 'normal' | 'hub';
/** The shards of one combined check (v2 map-reduce · policy check.shards). */
export type ShardKind = 'ratchet' | 'tsc' | 'isolation';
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

export function parseLandTrainPolicy(source: string): LandTrainPolicy {
  const d = parse(source) as Record<string, any> | null;
  if (!d || d.schema !== 1) throw new Error('land-train policy: schema 1 required');
  const p: LandTrainPolicy = {
    train: { maxCars: need(d.train?.max_cars, 'train.max_cars', 1), targetGreen: need(d.train?.target_green, 'train.target_green'), receiptMaxAgeMin: need(d.train?.receipt_max_age_min, 'train.receipt_max_age_min', 1) },
    risk: {
      baseGreen: need(d.risk?.base_green, 'risk.base_green'), floor: need(d.risk?.floor, 'risk.floor'), ceil: need(d.risk?.ceil, 'risk.ceil'),
      per100ChangedLines: need(d.risk?.per_100_changed_lines, 'risk.per_100_changed_lines'), hubTouch: need(d.risk?.hub_touch, 'risk.hub_touch'),
      perPriorRefusal: need(d.risk?.per_prior_refusal, 'risk.per_prior_refusal'), perPathRefusal: need(d.risk?.per_path_refusal, 'risk.per_path_refusal'), hubPaths: list(d.risk?.hub_paths, 'risk.hub_paths'), hubSuffixes: list(d.risk?.hub_suffixes, 'risk.hub_suffixes'),
    },
    isolate: { maxEjects: need(d.isolate?.max_ejects, 'isolate.max_ejects') },
    intake: { workers: need(d.intake?.workers, 'intake.workers', 1), window: need(d.intake?.window, 'intake.window', 1), idleSec: need(d.intake?.idle_sec, 'intake.idle_sec', 1),
      holdBackoffSec: need(d.intake?.hold_backoff_sec, 'intake.hold_backoff_sec', 1), cardAfterHolds: need(d.intake?.card_after_holds, 'intake.card_after_holds', 1),
      repairWorkers: d.intake?.repair_workers === undefined ? 2 : need(d.intake?.repair_workers, 'intake.repair_workers', 0) },
    check: { tscHosts: typeof d.check?.tsc_hosts === 'string' ? d.check.tsc_hosts : '', timeoutSec: need(d.check?.timeout_sec, 'check.timeout_sec', 1),
      shards: list(d.check?.shards, 'check.shards').map((k) => { if (!SHARD_KINDS.includes(k as ShardKind)) throw new Error(`land-train policy: check.shards: unknown shard ${k}`); return k as ShardKind; }),
      spotHosts: (typeof d.check?.spot_hosts === 'string' ? d.check.spot_hosts : '').split(/\s+/).filter(Boolean), avoidHosts: [] },
    classes: {
      scene: { maxCars: need(d.classes?.scene?.max_cars, 'classes.scene.max_cars', 1), pattern: regex(d.classes?.scene?.pattern, 'classes.scene.pattern'), skipIsolation: d.classes?.scene?.skip_isolation === true,
        baseGreen: need(d.classes?.scene?.base_green, 'classes.scene.base_green') },
      hub: { maxCars: need(d.classes?.hub?.max_cars, 'classes.hub.max_cars', 1), pattern: regex(d.classes?.hub?.pattern, 'classes.hub.pattern') },
    },
  };
  if (p.train.targetGreen > 1 || p.risk.floor > p.risk.ceil || p.risk.ceil > 1) throw new Error('land-train policy: probabilities must be within [0,1] and floor ≤ ceil');
  if (![p.train.maxCars, p.isolate.maxEjects, p.classes.scene.maxCars, p.classes.hub.maxCars].every(Number.isInteger)) throw new Error('land-train policy: max_cars and max_ejects are integers');
  return p;
}

/** One GREEN PR waiting to land. `receipt` = its admission ticket (same-head pregate GREEN dir). */
export interface Car {
  pr: number;
  head: string;
  /** Changed paths; null = unmeasured (rides alone). */
  files: string[] | null;
  changedLines: number;
  priorRefusals: number;
  receipt: string;
  /** v2 predictor: autopsied refusals on this car's most-refused path (train predictor ledger) · absent = 0. */
  pathRefusals?: number;
  /** LAND-TRAIN-HOLD-REVIEW-REQUIRED: intake found no clearing review of this head (land-review-hold.yaml) — the review node runs one. */
  reviewRequired?: boolean;
  /** LAND-TRAIN-BATCH-RESTORE: a stacked child released with its parent (queue note stack-parent:#N) — rides right behind it. */
  stackParent?: number;
}

export const touchesHub = (car: Car, policy: LandTrainPolicy): boolean =>
  (car.files ?? []).some((f) => policy.risk.hubPaths.includes(f) || policy.risk.hubSuffixes.some((s) => f.endsWith(s)) || policy.classes.hub.pattern.test(f));

/**
 * hub = touches a hub (whole-repo tsc trigger · runner · lockfile) → rides alone · scene = every changed file is a test, scene,
 * sim or doc → long train, no isolation stage · normal otherwise. Unmeasured files = normal (planTrain already lets it ride only first).
 */
export function carClass(car: Car, policy: LandTrainPolicy): CarClass {
  if (touchesHub(car, policy)) return 'hub';
  if (car.files && car.files.length && car.files.every((f) => policy.classes.scene.pattern.test(f))) return 'scene';
  return 'normal';
}

/** The size cap of a train led by a car of this class. */
export const classMaxCars = (cls: CarClass, policy: LandTrainPolicy): number =>
  cls === 'hub' ? policy.classes.hub.maxCars : cls === 'scene' ? policy.classes.scene.maxCars : policy.train.maxCars;

/** A train whose every car is scene-class skips the isolation stage of the combined check (it cannot collide in the registry). */
export const trainSkipsIsolation = (cars: readonly Car[], policy: LandTrainPolicy): boolean =>
  policy.classes.scene.skipIsolation && cars.length > 0 && cars.every((c) => carClass(c, policy) === 'scene');

/** Predicted probability that this car alone keeps a combined check green. */
export function carRisk(car: Car, policy: LandTrainPolicy): number {
  const r = policy.risk;
  // A scene car (tests · sims · docs only) can break nothing but its own files → its own prior (policy classes.scene.base_green).
  const base = carClass(car, policy) === 'scene' ? policy.classes.scene.baseGreen : r.baseGreen;
  let p = base - r.per100ChangedLines * Math.floor(Math.max(0, car.changedLines) / 100) - r.perPriorRefusal * Math.max(0, car.priorRefusals)
    - r.perPathRefusal * Math.max(0, car.pathRefusals ?? 0);
  if (touchesHub(car, policy)) p -= r.hubTouch;
  return Math.min(r.ceil, Math.max(r.floor, Math.round(p * 1000) / 1000));
}

export type Deferred = { pr: number; reason: 'overlap' | 'files-unknown' | 'size' | 'class' | 'stack'; with?: number[] };

/**
 * The next train from the queue (queue order = landing order). planTrain (src/self-implement/merge-train.ts) drops cars whose
 * files overlap a car already aboard (and unmeasured cars unless first); the first car's class sets the train's class and size
 * cap (scene 12 · normal 8 · hub 1 — policy classes); a scene train takes only scene cars, a hub car never joins a train; then the
 * adaptive size keeps cars in order while the product of their p stays ≥ target_green. The first car always rides.
 */
export function composeTrain(queue: readonly Car[], policy: LandTrainPolicy): { train: Car[]; deferred: Deferred[]; pGreen: number; cls: CarClass | null } {
  const byPr = new Map(queue.map((c) => [c.pr, c]));
  // A stacked child carries its parent's changes too (its diff to main includes them): when its parent is earlier in this queue, the
  // parent's files are not an overlap of the child — the child rides right behind it (build merges heads in order · child ⊇ parent).
  const ownFiles = (c: Car): string[] | null => {
    if (!c.files || c.stackParent === undefined) return c.files;
    const parent = queue.slice(0, queue.indexOf(c)).find((x) => x.pr === c.stackParent);
    const inherited = new Set(parent ? [...(parent.files ?? []), ...(ownFilesOf.get(parent.pr) ?? [])] : []);
    return c.files.filter((f) => !inherited.has(f));
  };
  const ownFilesOf = new Map<number, string[]>();
  for (const c of queue) if (c.files) ownFilesOf.set(c.pr, c.files);
  const candidates: TrainCandidate[] = queue.map((c) => { const f = ownFiles(c); return f ? { number: c.pr, head: c.head, files: f } : { number: c.pr, head: c.head, filesUnmeasured: true }; });
  // planTrain only separates overlaps here (no size cap: a class-deferred car must not take a seat); the class cap and the adaptive
  // size below decide how many ride.
  const planned = planTrain(candidates, { maxBatch: Math.max(1, candidates.length) });
  const deferred: Deferred[] = planned.deferred.map((d) => ({ pr: d.number, reason: d.reason, ...(d.with ? { with: d.with } : {}) }));
  const train: Car[] = [];
  let pGreen = 1;
  let cls: CarClass | null = null;
  let cap = 0;
  for (const c of planned.batch) {
    const car = byPr.get(c.number)!;
    // a stacked child whose parent is in this queue rides only if its parent rides (its parent-file exemption depends on it)
    if (car.stackParent !== undefined && byPr.has(car.stackParent) && !train.some((t) => t.pr === car.stackParent)) { deferred.push({ pr: car.pr, reason: 'stack', with: [car.stackParent] }); continue; }
    const p = carRisk(car, policy);
    const k = carClass(car, policy);
    if (train.length === 0) { cls = k; cap = classMaxCars(k, policy); train.push(car); pGreen *= p; continue; }
    if (k === 'hub' || (cls === 'scene' && k !== 'scene') || cls === 'hub') { deferred.push({ pr: car.pr, reason: 'class' }); continue; }
    if (train.length >= cap || pGreen * p < policy.train.targetGreen) { deferred.push({ pr: car.pr, reason: 'size' }); continue; }
    train.push(car); pGreen *= p;
  }
  return { train, deferred, pGreen: Math.round(pGreen * 1000) / 1000, cls };
}

/** A set of cars checked together. `ejects` = how many riskiest-first ejects led here (bounds the precise-exception search). */
export interface Probe {
  cars: Car[];
  ejects: number;
  /** The red signature of the probe this one was split from (isolation) — the same signature again hints a shared failure. */
  parentSig?: string;
  /** How isolation made this probe: the rest after an eject · the ejected car · one of two halves. */
  from?: 'rest' | 'ejected' | 'half';
  /** Isolation step id shared by the probes one red split produced. */
  group?: number;
}

/**
 * A red probe → the probes to check next (precise exception): one car = the culprit (no probe); otherwise eject the riskiest
 * car (lowest p · later in the queue on a tie) and check the rest first, then the ejected car alone. No risk signal (all cars
 * equally likely) or max_ejects spent → halves (queue order kept).
 */
export function isolateRed(probe: Probe, policy: LandTrainPolicy, failingFiles: readonly string[] = []): { culprit: Car | null; next: Probe[]; how: 'culprit' | 'owner' | 'eject' | 'halve' } {
  if (probe.cars.length <= 1) return { culprit: probe.cars[0] ?? null, next: [], how: 'culprit' };
  // Ownership first (12-04 live lesson): the check named failing files → the cars that changed them leave together; the rest
  // re-checks. Only when ownership splits the train (some own · some do not).
  const failing = new Set(failingFiles);
  const owners = probe.cars.filter((c) => (c.files ?? []).some((f) => failing.has(f)));
  if (owners.length && owners.length < probe.cars.length) {
    const rest = probe.cars.filter((c) => !owners.includes(c));
    return { culprit: null, next: [{ cars: rest, ejects: probe.ejects, from: 'rest' }, { cars: owners, ejects: probe.ejects, from: 'ejected' }], how: 'owner' };
  }
  const order = probe.cars.map((car, i) => ({ car, i, p: carRisk(car, policy) })).sort((a, b) => a.p - b.p || b.i - a.i);
  // Eject only on a risk signal: the riskiest car is strictly riskier than the safest one. Equal risk = no information → halves.
  if (probe.ejects < policy.isolate.maxEjects && order[0]!.p < order[order.length - 1]!.p) {
    const out = order[0]!.car;
    const rest = probe.cars.filter((c) => c !== out);
    return { culprit: null, next: [{ cars: rest, ejects: probe.ejects + 1, from: 'rest' }, { cars: [out], ejects: probe.ejects + 1, from: 'ejected' }], how: 'eject' };
  }
  const half = Math.ceil(probe.cars.length / 2);
  return { culprit: null, next: [{ cars: probe.cars.slice(0, half), ejects: probe.ejects, from: 'half' }, { cars: probe.cars.slice(half), ejects: probe.ejects, from: 'half' }], how: 'halve' };
}

/** Run KPIs (run ledger): checks per landing, wasted checks (checks that landed nothing), train green rate. */
export function trainKpis(r: { checks: number; greenChecks: number; landed: number; startedAt: number; endedAt: number }): {
  checks: number; landed: number; checksPerLanding: number | null; wastedChecks: number; greenRate: number | null; landingsPerHour: number | null;
} {
  const hours = Math.max(0, r.endedAt - r.startedAt) / 3_600_000;
  return {
    checks: r.checks, landed: r.landed,
    checksPerLanding: r.landed ? Math.round((r.checks / r.landed) * 100) / 100 : null,
    wastedChecks: r.checks - r.greenChecks,
    greenRate: r.checks ? Math.round((r.greenChecks / r.checks) * 100) / 100 : null,
    landingsPerHour: hours > 0 ? Math.round((r.landed / hours) * 10) / 10 : null,
  };
}
