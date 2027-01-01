// LAND-TRAIN-BUNDLE (0.4.5 P0 · 대표 12-04 05:57) — pure core of the land train: car risk (predicted pass probability),
// car composition (the existing planTrain file-overlap planner ⊕ an adaptive size from Π p ≥ target), the red-train isolation
// planner (eject the riskiest car first · halve after max_ejects) and the run KPIs.
import { planTrain, type TrainCandidate } from '../../self-implement/merge-train.js';
import type { FreshnessPolicy, LandTrainPolicy } from './policy.js';

export { parseLandTrainPolicy, type FreshnessPolicy, type LandDecidePolicy, type LandTrainPolicy, type ShardKind } from './policy.js';

export type CarClass = 'scene' | 'normal' | 'hub';

export interface FreshnessFacts { overlap?: string; base: string; behind: number; ageH: number; conflict: boolean; /** STALE-KEEPER: main commits base..main touching the car's own files · absent = unmeasured */ touched?: number }
export type FreshnessReason = 'behind' | 'age' | 'conflict' | 'pretsc-red';
export interface StaleDivert { pr: number; head: string; departedAt?: number; behind: number; ageH: number; touched?: number; why: FreshnessReason; detail: string }

export function staleReason(facts: FreshnessFacts, policy: FreshnessPolicy): FreshnessReason | null {
  // Conflicts always go to the repair lane and never count as car refusals.
  if (facts.conflict) return 'conflict';
  // STALE-KEEPER: the touch axis decides when it is measured — main moving elsewhere does not age a car.
  if (policy.touchCommits !== undefined && facts.touched !== undefined) return facts.touched > policy.touchCommits ? 'behind' : null;
  if (facts.behind > policy.maxBehind) return 'behind';
  if (facts.behind > 0 && facts.ageH > policy.maxBaseAgeH) return 'age';
  return null;
}


/** One GREEN PR waiting to land. `receipt` = its admission ticket (same-head pregate GREEN dir). */
interface TrainOwnDiff { readonly mergeBase: string; readonly changedLines: number }

export type TrainBoardingEnvelope = { readonly fingerprint: string } & (
  | { readonly lane: 'board' | 'review'; readonly receipt: string; readonly ownDiff: TrainOwnDiff; readonly reviewCleared: boolean;
      /** TRAIN-BOARD-REVIEW-GATE-FIRST: lane 'review' — the review admission's own why (reviewAdmission · land-review-hold.yaml). */
      readonly reviewWhy?: string }
  | { readonly lane: 'receipt' | 'repair' | 'unreadable' | 'conflict' | 'held'; readonly receipt: string | null;
      readonly ownDiff: TrainOwnDiff | null; readonly why: string;
      /** LAND-REVIEW-FAIL-BLOCKS-AT-MERGE: lane 'held' because the review admission blocks this head on a review FAIL (cls review-fail). */
      readonly reviewFail?: true }
);
export interface Car {
  /** Freshness checks that could not be measured before this car boarded. */
  pretscUnmeasured?: string;
  /** Measured producer attribution; never inferred from the PR author or title. */
  workerBody?: string;
  missionCell?: string;
  cheapJob?: string;
  repo?: string;
  leverage?: { score: number; reasons: string[]; p0: boolean };
  pr: number;
  head: string;
  /** Changed paths; null = unmeasured (rides alone). */
  files: string[] | null;
  changedLines: number;
  priorRefusals: number;
  receipt: string;
  boarding?: TrainBoardingEnvelope;
  /** v2 predictor: autopsied refusals on this car's most-refused path (train predictor ledger) · absent = 0. */
  pathRefusals?: number;
  /** LAND-TRAIN-HOLD-REVIEW-REQUIRED: intake found no clearing review of this head (land-review-hold.yaml) — the review node runs one. */
  reviewRequired?: boolean;
  /** Intake admission cleared a car that needed a review. Keep it eligible for reviewed-first boarding. */
  reviewCleared?: boolean;
  /** LAND-TRAIN-BATCH-RESTORE: a stacked child released with its parent (queue note stack-parent:#N) — rides right behind it. */
  stackParent?: number;
}

export const touchesHub = (car: Pick<Car, 'files'>, policy: LandTrainPolicy): boolean =>
  (car.files ?? []).some((f) => policy.risk.hubPaths.includes(f) || policy.risk.hubSuffixes.some((s) => f.endsWith(s)) || policy.classes.hub.pattern.test(f));

/**
 * hub = touches a hub (whole-repo tsc trigger · runner · lockfile) → rides alone · scene = every changed file is a test, scene,
 * sim or doc → long train, no isolation stage · normal otherwise. Unmeasured files = normal (planTrain already lets it ride only first).
 */
export function carClass(car: Pick<Car, 'files'>, policy: LandTrainPolicy): CarClass {
  if (touchesHub(car, policy)) return 'hub';
  if (car.files && car.files.length && car.files.every((f) => policy.classes.scene.pattern.test(f))) return 'scene';
  return 'normal';
}

/** The size cap of a train led by a car of this class. */
export const classMaxCars = (cls: CarClass, policy: LandTrainPolicy): number =>
  cls === 'hub' ? policy.classes.hub.maxCars : cls === 'scene' ? policy.classes.scene.maxCars : policy.train.maxCars;

/** A train whose every car is scene-class skips the isolation stage of the combined check (it cannot collide in the registry). */
export const trainSkipsIsolation = (cars: readonly Car[], policy: LandTrainPolicy): boolean =>
  policy.classes.scene.skipIsolation && cars.length > 0 && cars.every((c) => !c.receipt.startsWith('opwaiver-') && carClass(c, policy) === 'scene');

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
 * cap (scene 12 · normal 8 · hub 1 — policy classes); a scene train takes only scene cars (or, with classes.scene.rides_with_normal,
 * becomes a normal train when a normal car joins), a hub car never joins a train; then the adaptive size keeps cars in order while
 * the product of their p stays ≥ target_green. The first car always rides.
 * TRAIN-BATCH-COMPOSE (12-08): with ≥ train.min_cars_backlog free cars waiting, the first train.min_cars cars (capped by the class
 * cap) ride whatever Π p says — a car below train.solo_below never shares a train, either way. A red train is still isolated
 * (prefix search · owner eject · culprit), so the floor trades a few extra isolation checks for not checking one car at a time.
 */
export function composeTrain(queue: readonly Car[], policy: LandTrainPolicy, /** each car is checked alone, never as one bundle */ alone = false): { train: Car[]; deferred: Deferred[]; pGreen: number; cls: CarClass | null; unread: { pr: number; with: number[] }[] } {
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
  const candidates: TrainCandidate[] = queue.map((c) => { const f = ownFiles(c); return f ? { number: c.pr, head: c.head, repo: c.repo, files: f } : { number: c.pr, head: c.head, filesUnmeasured: true }; });
  // planTrain only separates overlaps here (no size cap: a class-deferred car must not take a seat); the class cap and the adaptive
  // size below decide how many ride.
  const planned = planTrain(candidates, { maxBatch: Math.max(1, candidates.length), unreadRides: alone && policy.individual?.unreadRides === true });
  const deferred: Deferred[] = planned.deferred.map((d) => ({ pr: d.number, reason: d.reason, ...(d.with ? { with: d.with } : {}) }));
  const train: Car[] = [];
  let pGreen = 1;
  let cls: CarClass | null = null;
  let cap = 0;
  const soloBelow = policy.train.soloBelow ?? 0;
  // the floor counts the cars that could board at all (not deferred by overlap · not hub · not risky alone)
  const boardable = planned.batch.filter((c) => { const car = byPr.get(c.number)!; return carClass(car, policy) !== 'hub' && carRisk(car, policy) >= soloBelow; }).length;
  const floor = boardable >= (policy.train.minCarsBacklog ?? Infinity) ? (policy.train.minCars ?? 1) : 1;
  let solo = false;
  for (const c of planned.batch) {
    const car = byPr.get(c.number)!;
    // a stacked child whose parent is in this queue rides only if its parent rides (its parent-file exemption depends on it)
    if (car.stackParent !== undefined && byPr.has(car.stackParent) && !train.some((t) => t.pr === car.stackParent)) { deferred.push({ pr: car.pr, reason: 'stack', with: [car.stackParent] }); continue; }
    const p = carRisk(car, policy);
    const k = carClass(car, policy);
    if (train.length === 0) { cls = k; cap = classMaxCars(k, policy); solo = p < soloBelow; train.push(car); pGreen *= p; continue; }
    if (k === 'hub' || cls === 'hub') { deferred.push({ pr: car.pr, reason: 'class' }); continue; }
    // a scene train that takes a normal car is a normal train: the normal cap holds and the isolation stage comes back — the class
    // and cap change only once the car actually boards (a deferred normal car leaves a scene train its scene cap)
    let nextCls: CarClass | null = cls; let nextCap: number = cap;
    if (cls === 'scene' && k !== 'scene') {
      if (!policy.classes.scene.ridesWithNormal || train.length >= classMaxCars('normal', policy)) { deferred.push({ pr: car.pr, reason: 'class' }); continue; }
      nextCls = 'normal'; nextCap = classMaxCars('normal', policy);
    }
    const underFloor = train.length < Math.min(floor, nextCap) && !solo && p >= soloBelow;
    if (train.length >= nextCap || solo || p < soloBelow || (pGreen * p < policy.train.targetGreen && !underFloor)) { deferred.push({ pr: car.pr, reason: 'size' }); continue; }
    cls = nextCls; cap = nextCap;
    train.push(car); pGreen *= p;
  }
  const rides = new Set(train.map(car => car.pr));
  const unread = (planned.unread ?? []).flatMap(u => { const beside = u.with.filter(pr => rides.has(pr)); return rides.has(u.number) && beside.length ? [{ pr: u.number, with: beside }] : []; });
  return { train, deferred, pGreen: Math.round(pGreen * 1000) / 1000, cls, unread };
}

/** A set of cars checked together. `ejects` = how many riskiest-first ejects led here (bounds the precise-exception search). */
export interface Probe {
  cars: Car[];
  ejects: number;
  /** The red signature of the probe this one was split from (isolation) — the same signature again hints a shared failure. */
  parentSig?: string;
  /** How isolation made this probe: the rest after an eject · the ejected car · one of two halves · a GREEN prefix / a solo red head
   *  from the parallel prefix search (TRAIN-BUNDLE-FIRST) · the same cars again after an unmeasured check. */
  from?: 'rest' | 'ejected' | 'half' | 'prefix' | 'again';
  /** Isolation step id shared by the probes one red split produced. */
  group?: number;
}

/**
 * A red probe → the probes to check next (precise exception): one car = the culprit (no probe); otherwise eject the riskiest
 * car (lowest p · later in the queue on a tie) and check the rest first, then the ejected car alone. No risk signal (all cars
 * equally likely) or max_ejects spent → halves (queue order kept).
 */
export const normalizeRepoPath = (value: string): string => {
  let path = value.trim().replace(/\\/g, '/');
  path = path.replace(/^file:\/\//i, '').replace(/^\.\//, '');
  path = path.replace(/^\/+?(?:[^/]+\/)*?(?=(?:src|scripts|test|apps|graphs|docs|catalog)\/)/, '');
  return path.replace(/:\d+(?::\d+)?$/, '');
};

export function isolateRed(probe: Probe, policy: LandTrainPolicy, failingFiles: readonly string[] = []): { culprit: Car | null; next: Probe[]; how: 'culprit' | 'owner' | 'eject' | 'halve' } {
  if (probe.cars.length <= 1) return { culprit: probe.cars[0] ?? null, next: [], how: 'culprit' };
  // Ownership first (12-04 live lesson): the check named failing files → the cars that changed them leave together; the rest
  // re-checks. Normalize harmless runner presentation before matching.
  const failing = new Set(failingFiles.map(normalizeRepoPath));
  const owners = probe.cars.filter((c) => (c.files ?? []).some((f) => failing.has(normalizeRepoPath(f))));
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

/**
 * TRAIN-BUNDLE-FIRST (대표 12-07 11:0x «한 번에 착지가 이뤄져야 하는데 그래서 속도가 안 난다»): the prefix lengths a red train of
 * `n` cars checks at once — n/2, n/4 … 1 (ceil · distinct · descending). 12 → [6, 3, 2, 1] · 8 → [4, 2, 1] · 3 → [2, 1].
 */
export function prefixLengths(n: number): number[] {
  const out: number[] = [];
  for (let k = Math.ceil(n / 2); n > 1; k = Math.ceil(k / 2)) { if (k < n && !out.includes(k)) out.push(k); if (k <= 1) break; }
  return out;
}

/**
 * The parallel prefix search's verdict: the longest GREEN prefix lands now · the cars between it and the shortest RED prefix above it
 * are the suspects (one probe, isolated further) · the cars past that red prefix were never measured on their own → next train.
 * `green` 0 = no prefix green: a RED prefix of one car = that car is red alone (classified like any solo red) · otherwise unknown.
 */
export function prefixOutcome(n: number, rows: readonly { len: number; verdict: 'green' | 'red' | 'unmeasured' }[]): { green: number; redAbove: number | null; soloRed: boolean } {
  const green = Math.max(0, ...rows.filter((r) => r.verdict === 'green').map((r) => r.len));
  const reds = rows.filter((r) => r.verdict === 'red' && r.len > green).map((r) => r.len);
  const redAbove = reds.length ? Math.min(...reds) : null;
  return { green, redAbove: redAbove ?? (green > 0 ? n : null), soloRed: green === 0 && rows.some((r) => r.len === 1 && r.verdict === 'red') };
}

/** A suite killed after reporting a failing test still contains a measured failure, not just a host signal. */
export const infraRedOf = (detail: string, policy: LandTrainPolicy): string | null => {
  if (/\bRATCHET_TEST\s+\(fail\)/u.test(detail) && /(?:terminated by signal SIGTERM|\brc=124\b)/u.test(detail)) return null;
  return (policy.check.infraRed ?? []).find((re) => re.test(detail))?.source ?? null;
};

/**
 * TRAIN-BUNDLE-FIRST KPI over the run ledger rows (oldest first) since `sinceMs`: a landing train = a GREEN combined check at least one
 * of whose cars has a later `train.landed` row of the same train id (#43689 review: a green check whose land was refused or re-checked
 * is not a landing) · its size = the cars of that check that landed · one-car share · all checks in the window.
 */
export function trainBundleKpi(rows: readonly Record<string, unknown>[], sinceMs: number): { landingTrains: number; carsPerLanding: number | null; soloShare: number | null; checks: number } {
  const at = (r: Record<string, unknown>) => Date.parse(String(r.at ?? r.ts ?? ''));
  const inWindow = (r: Record<string, unknown>) => { const t = at(r); return !Number.isNaN(t) && t >= sinceMs; };
  const checks = rows.filter((r) => r.event === 'train.check' && Array.isArray(r.cars) && inWindow(r));
  const sizes: number[] = [];
  rows.forEach((r, i) => {
    if (r.event !== 'train.check' || r.verdict !== 'green' || !Array.isArray(r.cars) || !inWindow(r)) return;
    const cars = new Set((r.cars as unknown[]).map(Number));
    // train ids restart per run (#43689 review): a car's land counts only before its next check — a later check of the same car means
    // this one did not land it (another run's `train.landed` with the same train id is never joined to it)
    const landed = new Set<number>(); const closed = new Set<number>();
    for (let k = i + 1; k < rows.length && landed.size + closed.size < cars.size; k++) {
      const x = rows[k]!;
      const pr = Number(x.pr);
      // same run when both lines carry one (TRAIN-BUNDLE-FIRST ledgers) · older lines without it join on train id only
      const sameRun = r.run === undefined || x.run === undefined || x.run === r.run;
      if (x.event === 'train.landed' && x.train === r.train && sameRun && cars.has(pr) && !closed.has(pr)) landed.add(pr);
      // a later check of the car closes it — another run's check only when either line has no run id (older ledgers)
      const otherRun = r.run !== undefined && x.run !== undefined && x.run !== r.run;
      if (x.event === 'train.check' && Array.isArray(x.cars) && !otherRun) for (const c of x.cars as unknown[]) { const n = Number(c); if (cars.has(n) && !landed.has(n)) closed.add(n); }
    }
    if (landed.size) sizes.push(landed.size);
  });
  const sum = sizes.reduce((a, b) => a + b, 0);
  return { landingTrains: sizes.length, carsPerLanding: sizes.length ? Math.round((sum / sizes.length) * 100) / 100 : null,
    soloShare: sizes.length ? Math.round((sizes.filter((x) => x === 1).length / sizes.length) * 100) / 100 : null, checks: checks.length };
}

/**
 * LAND-TRAIN-BATCH-ZERO (12-19 15:2x KST · train.jsonl 6h): landed trains 35 = all one car, read as «bundling broken» — but
 * green-intake 39 (6.5/h) · green → take p50 11 s · trains busy 43 % of the window. The KPI line showed only the one-car share.
 * These are the observed numbers next to it (no verdict — follow-up LAND-TRAIN-SUPPLY-VERDICT):
 * takes · cars per take · one-car take share · green intakes per hour · idle share = the window minus the union of
 * [train.take → the next train.serve-done carrying any of its cars] (a take with no serve-done yet is busy until `nowMs`).
 * Count starts in the window only. A completed run that crosses the boundary also contributes busy time.
 * An unmatched older take alone cannot establish activity in this window.
 */
export function trainFlowKpi(rows: readonly Record<string, unknown>[], sinceMs: number, nowMs: number):
  { takes: number; carsPerTake: number | null; oneCarTakeShare: number | null; greenIntakePerHour: number | null; idleShare: number | null } {
  const at = (r: Record<string, unknown>) => Date.parse(String(r.at ?? r.ts ?? ''));
  const inWindow = (r: Record<string, unknown>) => { const t = at(r); return !Number.isNaN(t) && t >= sinceMs && t <= nowMs; };
  const spans: [number, number][] = []; const takes: number[] = [];
  // Reverse append order keeps same-ms pairs ordered and avoids rescanning the ledger for each old take.
  const nextDone = new Map<number, { index: number; time: number }>();
  for (let i = rows.length - 1; i >= 0; i--) {
    const row = rows[i]!;
    const time = at(row);
    if (!Number.isFinite(time)) continue;
    if (row.event === 'train.serve-done' && Array.isArray(row.cars)) {
      for (const car of row.cars) nextDone.set(Number(car), { index: i, time });
      continue;
    }
    if (row.event !== 'train.take' || !Array.isArray(row.prs) || !row.prs.length || time > nowMs) continue;
    const prs = new Set(row.prs.map(Number));
    if (time >= sinceMs) takes.push(prs.size);
    let done: { index: number; time: number } | undefined;
    for (const pr of prs) {
      const candidate = nextDone.get(pr);
      if (candidate && (!done || candidate.index < done.index)) done = candidate;
    }
    // POST-LAND-CORE-48234 ②: this take owns the serve-done it paired with — an earlier take of the same PR (a re-departure
    //   later in the ledger took the done) must not pair with it again, or a stale take outside the window reads as busy.
    for (const pr of prs) nextDone.delete(pr);
    if (!done && time < sinceMs) continue;
    const start = Math.max(time, sinceMs);
    const end = Math.min(done?.time ?? nowMs, nowMs);
    if (end > start) spans.push([start, end]);
  }
  spans.sort((p, q) => p[0] - q[0]);
  let busy = 0; let cur: [number, number] | null = null;
  for (const sp of spans) { if (cur && sp[0] <= cur[1]) cur[1] = Math.max(cur[1], sp[1]); else { if (cur) busy += cur[1] - cur[0]; cur = [sp[0], sp[1]]; } }
  if (cur) busy += cur[1] - cur[0];
  const windowMs = nowMs - sinceMs; const r2 = (x: number) => Math.round(x * 100) / 100;
  const intakes = rows.filter((r) => r.event === 'train.green-intake' && inWindow(r)).length;
  return { takes: takes.length, carsPerTake: takes.length ? r2(takes.reduce((p, q) => p + q, 0) / takes.length) : null,
    oneCarTakeShare: takes.length ? r2(takes.filter((n) => n === 1).length / takes.length) : null,
    greenIntakePerHour: windowMs > 0 ? Math.round((intakes / (windowMs / 3_600_000)) * 10) / 10 : null,
    idleShare: (takes.length || spans.length) && windowMs > 0 ? r2(Math.max(0, 1 - busy / windowMs)) : null };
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
