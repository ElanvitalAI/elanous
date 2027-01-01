// FLEET-HARVEST-ROUTE-1 (0.4.14 P0 · 대표 12-13 16:4x) — two fleet harvesters, one owner per PR. Policy: graphs/policies/fleet-harvest-route.yaml.
//
// S: fleet PRs reach the train through the fleet conductor's pass node and through the OP shell harvester. Both live (대표: the shell is
//    not retired until the fleet harvester proves itself) — so each PR needs exactly one owner at a time.
// C: without a claim the two harvesters double-board a PR, or each leaves it to the other (lost).
// Q: who handles PR N at head H now — and when may the shell step down?
// A: `claimHarvest` = one mutex'd read-decide-write per PR: a fleet envelope (`<pr>.envelope.json`) routes the PR to the fleet; no
//    envelope routes it to the shell; an envelope the fleet did not move (ready) within route.fleet_ttl_min goes to the shell as the
//    safety net. A live lease of the other harvester is respected even when the PR head moves. Every decision is one KPI row; `summarizeHarvest`
//    ⊕ `promotionVerdict` read those rows against the policy's promotion gate.
//
// 세 얼굴: 관측 = the KPI ledger (kpi.ledger · claim / ready / safety-net rows) ⊕ the claim files / 판단 근거 = the policy ⊕ the envelope ⊕
//          the lease / 수복과 인계 = an expired lease or a stale mutex is taken over · a fleet miss past the TTL is picked by the shell ·
//          the retire step is a verdict for the crown, never an automatic switch-off.
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, readdirSync, rmSync, rmdirSync, statSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { Database } from 'bun:sqlite';
import { dirname, join } from 'node:path';
import { policiesDir } from '../ops-values/reader.js';

export type Harvester = 'fleet' | 'shell';

export interface HarvestRoutePolicy {
  readonly claimsDir: string;
  readonly leaseMin: number;
  readonly mutexStaleSec: number;
  readonly fleetTtlMin: number;
  readonly kpiLedger: string;
  readonly promotion: {
    readonly windowDays: number;
    readonly draftDwellP50MaxMin: number;
    readonly doubleBoardingMax: number;
    readonly lostMax: number;
    readonly retireAfterZeroSafetyNetDays: number;
  };
}

/** The fleet's boarding envelope (design §4.2): the PR identity ⊕ what the fleet had in hand when it took the PR. */
export interface Envelope {
  readonly pr: number;
  readonly head: string;
  readonly at: string;
  readonly cell: string | null;
  readonly receipt: string | null;
  /** set when the fleet made the PR ready — the fleet's part is done; the green intake boards it */
  readonly readiedAt?: string;
  /** envelope fields the fleet could not fill (observability: why a PR boarded without them) */
  readonly missing: readonly string[];
}

export interface Claim {
  readonly pr: number;
  readonly head: string;
  readonly by: Harvester;
  readonly at: string;
  readonly until: string;
  readonly why: string;
  readonly safetyNet: boolean;
}

export interface Route { readonly owner: Harvester; readonly why: string; readonly safetyNet: boolean }

const num = (v: unknown, key: string): number => {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) throw new Error(`fleet-harvest-route policy: ${key} must be a non-negative number`);
  return v;
};
const str = (v: unknown, key: string): string => {
  if (typeof v !== 'string' || !v) throw new Error(`fleet-harvest-route policy: ${key} must be a non-empty string`);
  return v;
};

/** Parse the policy object (Bun.YAML / yaml output) — every number comes from the YAML, a missing key throws. */
export function parseHarvestRoutePolicy(doc: unknown): HarvestRoutePolicy {
  const d = (doc ?? {}) as Record<string, Record<string, unknown> | undefined>;
  const c = d.claims ?? {}; const r = d.route ?? {}; const p = d.promotion ?? {}; const k = d.kpi ?? {};
  return {
    claimsDir: str(c.dir, 'claims.dir'),
    leaseMin: num(c.lease_min, 'claims.lease_min'),
    mutexStaleSec: num(c.mutex_stale_sec, 'claims.mutex_stale_sec'),
    fleetTtlMin: num(r.fleet_ttl_min, 'route.fleet_ttl_min'),
    kpiLedger: str(k.ledger, 'kpi.ledger'),
    promotion: {
      windowDays: num(p.window_days, 'promotion.window_days'),
      draftDwellP50MaxMin: num(p.draft_dwell_p50_max_min, 'promotion.draft_dwell_p50_max_min'),
      doubleBoardingMax: num(p.double_boarding_max, 'promotion.double_boarding_max'),
      lostMax: num(p.lost_max, 'promotion.lost_max'),
      retireAfterZeroSafetyNetDays: num(p.retire_after_zero_safety_net_days, 'promotion.retire_after_zero_safety_net_days'),
    },
  };
}

const MIN = 60_000;

/** Pure routing: who owns this PR at this head now (the caller's claim is granted iff owner === by). */
export function routeHarvest(i: { by: Harvester; head: string; now: number; envelope: Envelope | null; claim: Claim | null }, p: HarvestRoutePolicy): Route {
  // an envelope of another head does not bind this head: the fleet vouched for the old head only (a moved head is pregated again)
  const env = i.envelope && i.envelope.head === i.head ? i.envelope : null;
  const lease = i.claim && Date.parse(i.claim.until) > i.now ? i.claim : null;
  // a live lease of the other harvester always wins — the TTL safety net starts only after the fleet's lease ran out (no overlap)
  if (lease && lease.by !== i.by) return { owner: lease.by, why: `leased by ${lease.by} until ${lease.until}`, safetyNet: lease.safetyNet };
  if (!env) return { owner: 'shell', why: i.envelope ? `fleet envelope is for head ${i.envelope.head.slice(0, 12)}, not this head` : 'no fleet envelope', safetyNet: false };
  if (env.readiedAt) return { owner: 'fleet', why: `fleet readied at ${env.readiedAt}`, safetyNet: false };
  if (i.now - Date.parse(env.at) > p.fleetTtlMin * MIN) return { owner: 'shell', why: `fleet envelope ${env.at} not moved within ${p.fleetTtlMin} min — shell safety net`, safetyNet: true };
  return { owner: 'fleet', why: `fleet envelope ${env.at}`, safetyNet: false };
}

const readJson = <T>(path: string): T | null => {
  try { return JSON.parse(readFileSync(path, 'utf8')) as T; }
  catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null; throw e; }
};
// A short cross-process transaction fences both ownership changes and the final
// ownership check + rename. A paused process cannot commit after a takeover.
function fenced<T>(lock: string, busy: T, action: () => T): T {
  const db = new Database(`${lock}.fence.sqlite`, { create: true });
  try {
    try { db.exec('BEGIN IMMEDIATE'); }
    catch (e) { if ((e as { code?: string }).code === 'SQLITE_BUSY') return busy; throw e; }
    try {
      const result = action();
      db.exec('COMMIT');
      return result;
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
  } finally { db.close(); }
}

const writeAtomicIfOwned = (path: string, value: unknown, owns: () => boolean, lock?: string): boolean => {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${randomUUID()}.tmp`;
  writeFileSync(tmp, JSON.stringify(value) + '\n');
  try {
    if (!owns()) return false;
    const commit = () => {
      if (!owns()) return false;
      renameSync(tmp, path);
      return true;
    };
    return lock ? fenced(lock, false, commit) : commit();
  } finally { rmSync(tmp, { force: true }); }
};

export interface HarvestPaths { readonly claims: string; readonly ledger: string }
export const harvestPaths = (stateRoot: string, p: HarvestRoutePolicy): HarvestPaths =>
  ({ claims: join(stateRoot, p.claimsDir), ledger: join(stateRoot, p.kpiLedger) });

export function appendHarvestRow(paths: HarvestPaths, row: Record<string, unknown>): void {
  mkdirSync(dirname(paths.ledger), { recursive: true });
  appendFileSync(paths.ledger, JSON.stringify(row) + '\n');
}

const mergeEnvelope = (existing: Envelope | null, env: Envelope): Envelope | null => {
  if (existing) {
    if (Date.parse(existing.at) > Date.parse(env.at)) return null;
    if (existing.head === env.head && existing.readiedAt && !env.readiedAt) return { ...env, readiedAt: existing.readiedAt };
  }
  return env;
};

/** Atomically read, transform, and write `<pr>.envelope.json` under the PR mutex (aborts if ownership is lost). */
export function updateEnvelope(
  paths: HarvestPaths,
  pr: number,
  now: number,
  policy: HarvestRoutePolicy,
  fn: (current: Envelope | null) => Envelope | null,
): { ok: boolean; busy?: boolean; envelope: Envelope | null } {
  mkdirSync(paths.claims, { recursive: true });
  const lk = join(paths.claims, `${pr}.lk`);
  const m = acquireMutexToken(lk, now, policy);
  if (!m) return { ok: false, busy: true, envelope: readEnvelope(paths, pr) };
  try {
    const file = join(paths.claims, `${pr}.envelope.json`);
    const current = readEnvelope(paths, pr);
    const next = fn(current);
    if (!next || next === current) return { ok: true, envelope: current };
    if (!writeAtomicIfOwned(file, next, m.owns, lk)) return { ok: false, busy: true, envelope: readEnvelope(paths, pr) };
    return { ok: true, envelope: next };
  } finally {
    m.release();
  }
}

/** The fleet writes its envelope when it takes a PR (pass node) — the shell's claim reads it. */
export function writeEnvelope(paths: HarvestPaths, env: Envelope, policy?: HarvestRoutePolicy, now?: number): boolean {
  const p = policy ?? parseHarvestRoutePolicy(Bun.YAML.parse(readFileSync(join(policiesDir(), 'fleet-harvest-route.yaml'), 'utf8')));
  let wrote = false;
  const res = updateEnvelope(paths, env.pr, now ?? Date.parse(env.at), p, (existing) => {
    const next = mergeEnvelope(existing, env);
    if (!next) return existing;
    wrote = true;
    return next;
  });
  return res.ok && wrote;
}
export const readEnvelope = (paths: HarvestPaths, pr: number): Envelope | null => readJson<Envelope>(join(paths.claims, `${pr}.envelope.json`));

export type ClaimResult = Route & { readonly granted: boolean; readonly busy?: boolean };

// Publish only nonempty directories. Both release and stale takeover rename the
// observed token itself. A delayed owner cannot move a successor's different token,
// and rmdir cannot remove a newly published nonempty directory.
function retire(lock: string, token: string): void {
  const retired = lock + '.' + token;
  try { renameSync(join(lock, token), retired); }
  catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') return; throw e; }
  try { rmdirSync(lock); }
  catch (e) { if (!['ENOENT', 'ENOTEMPTY', 'EEXIST'].includes((e as NodeJS.ErrnoException).code ?? '')) throw e; }
  rmdirSync(retired);
}

interface MutexToken { readonly owns: () => boolean; readonly release: () => void }

function acquireMutexToken(lock: string, now: number, policy: HarvestRoutePolicy): MutexToken | null {
  return fenced<MutexToken | null>(lock, null, () => acquireMutexTokenFenced(lock, now, policy));
}

function acquireMutexTokenFenced(lock: string, now: number, policy: HarvestRoutePolicy): MutexToken | null {
  try {
    const [owner] = readdirSync(lock);
    if (owner) {
      if (now - statSync(join(lock, owner)).mtimeMs <= policy.mutexStaleSec * 1000) return null;
      retire(lock, owner);
    }
  } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e; }
  const token = randomUUID();
  const stage = lock + '.' + token;
  mkdirSync(stage);
  mkdirSync(join(stage, token));
  try { renameSync(stage, lock); }
  catch (e) {
    rmdirSync(join(stage, token));
    rmdirSync(stage);
    if (['ENOTEMPTY', 'EEXIST'].includes((e as NodeJS.ErrnoException).code ?? '')) return null;
    throw e;
  }
  return {
    owns: () => existsSync(join(lock, token)),
    release: () => { fenced(lock, undefined, () => retire(lock, token)); },
  };
}

export function acquireMutex(lock: string, now: number, policy: HarvestRoutePolicy): (() => void) | null {
  return acquireMutexToken(lock, now, policy)?.release ?? null;
}

/** One mutex'd read-decide-write. Two claimers at once: the mutex lets one through; the other reads its fresh lease. */
export function claimHarvest(
  paths: HarvestPaths,
  req: { pr: number; head: string; by: Harvester },
  now: number,
  p: HarvestRoutePolicy,
  beforeWrite?: () => void,
): ClaimResult {
  mkdirSync(paths.claims, { recursive: true });
  const lk = join(paths.claims, `${req.pr}.lk`);
  const refused = (why: string): ClaimResult => {
    appendHarvestRow(paths, { at: new Date(now).toISOString(), event: 'claim', harvester: req.by, pr: req.pr, head: req.head, granted: false, why });
    return { owner: req.by === 'fleet' ? 'shell' : 'fleet', why, safetyNet: false, granted: false, busy: true };
  };
  const m = acquireMutexToken(lk, now, p);
  if (!m) return refused('mutex held by another claimer');
  try {
    const file = join(paths.claims, `${req.pr}.json`);
    const route = routeHarvest({ by: req.by, head: req.head, now, envelope: readEnvelope(paths, req.pr), claim: readJson<Claim>(file) }, p);
    beforeWrite?.();
    const granted = route.owner === req.by;
    if (granted) {
      const claim: Claim = {
        pr: req.pr, head: req.head, by: req.by, at: new Date(now).toISOString(),
        until: new Date(now + p.leaseMin * MIN).toISOString(), why: route.why, safetyNet: route.safetyNet,
      };
      if (!writeAtomicIfOwned(file, claim, m.owns, lk)) return refused('mutex lost to another claimer');
    } else if (!m.owns()) {
      return refused('mutex lost to another claimer');
    }
    appendHarvestRow(paths, { at: new Date(now).toISOString(), event: route.safetyNet && granted ? 'safety-net' : 'claim', harvester: req.by,
      pr: req.pr, head: req.head, granted, owner: route.owner, why: route.why });
    return { ...route, granted };
  } finally {
    m.release();
  }
}

const ACTIONS = new Set(['ready', 'repair', 'pregate', 'pregate-new-head', 'closed']);
export interface HarvestRow { at: string; event: string; harvester: Harvester; pr: number; head?: string; granted?: boolean; dwellMin?: number }
export interface HarvesterSummary { picked: number; readied: number; landed: number; landRate: number | null; dwellP50Min: number | null; safetyNet: number }
export interface HarvestSummary { fleet: HarvesterSummary; shell: HarvesterSummary; doubleBoarding: number; lost: number }

const median = (xs: number[]): number | null => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b); const m = s.length >> 1;
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
};

/** KPI over [from, to): per harvester picked (distinct PR/head pairs granted) · readied · landed · land rate · draft dwell p50 · safety-net picks ·
 *  double boarding (a PR readied by both) · lost (an envelope the fleet took that neither harvester readied, landed or handed over). */
export function summarizeHarvest(rows: readonly HarvestRow[], from: number, to: number, fleetTtlMin = 0): HarvestSummary {
  // Legacy headless rows match only other headless rows.
  const key = (r: HarvestRow) => r.pr + ':' + (r.head ?? '');
  const upTo = rows.filter(r => Date.parse(r.at) < to);
  const inWin = upTo.filter(r => Date.parse(r.at) >= from);
  const one = (h: Harvester): HarvesterSummary => {
    const mine = inWin.filter(r => r.harvester === h);
    // picked = a granted claim, or an action row (a harvester that ran without the door — the shell before this lands — still counts)
    const picked = new Set(mine.filter(r => ((r.event === 'claim' || r.event === 'safety-net') && r.granted) || ACTIONS.has(r.event)).map(key));
    const readied = mine.filter(r => r.event === 'ready');
    const landed = new Set(mine.filter(r => r.event === 'landed' && picked.has(key(r))).map(key));
    return { picked: picked.size, readied: readied.length, landed: landed.size, landRate: picked.size ? landed.size / picked.size : null,
      dwellP50Min: median(readied.map(r => r.dwellMin).filter((x): x is number => typeof x === 'number')),
      safetyNet: new Set(mine.filter(r => r.event === 'safety-net' && r.granted).map(key)).size };
  };
  // across the window edge: a PR readied by both harvesters (one of them inside the window) · an envelope older than the fleet TTL at
  // `to` that nobody readied, landed, repaired, closed or picked as the safety net by `to` (yesterday's envelope still counts today)
  const readyBy = new Map<string, Set<Harvester>>();
  for (const r of upTo.filter(x => x.event === 'ready')) readyBy.set(key(r), (readyBy.get(key(r)) ?? new Set()).add(r.harvester));
  const readyInWin = new Set(inWin.filter(r => r.event === 'ready').map(key));
  const handled = new Set(upTo.filter(r => ['ready', 'landed', 'repair', 'closed'].includes(r.event) || (r.event === 'safety-net' && r.granted)).map(key));
  const envelopes = new Set(upTo.filter(r => r.event === 'envelope' && Date.parse(r.at) <= to - fleetTtlMin * MIN).map(key));
  return { fleet: one('fleet'), shell: one('shell'), doubleBoarding: [...readyBy].filter(([pr, s]) => s.size > 1 && readyInWin.has(pr)).length,
    lost: [...envelopes].filter(pr => !handled.has(pr)).length };
}

export type PromotionStage = 'both-live' | 'shell-safety-net-only' | 'shell-retire-ready';
/** Days are oldest → newest daily summaries. Promotion = window_days in a row where both harvesters were measured and the fleet met the
 *  gate (fleet land rate ≥ shell · dwell p50 · double boarding · lost) — a day without a shell sample proves nothing. After that the
 *  shell only catches fleet misses, so later days need the fleet part of the gate only; retire = the last retire_after_zero_safety_net_days
 *  of that phase had 0 safety-net picks. Retire is a verdict reported to the crown — the caller never switches the shell off by itself. */
export function promotionVerdict(days: readonly HarvestSummary[], p: HarvestRoutePolicy): { stage: PromotionStage; why: string } {
  const n = p.promotion.windowDays; const r = p.promotion.retireAfterZeroSafetyNetDays;
  const fleetOk = (d: HarvestSummary): boolean => d.fleet.landRate !== null && d.fleet.dwellP50Min !== null
    && d.fleet.dwellP50Min <= p.promotion.draftDwellP50MaxMin && d.doubleBoarding <= p.promotion.doubleBoardingMax && d.lost <= p.promotion.lostMax;
  const strict = (d: HarvestSummary): boolean => fleetOk(d) && d.shell.landRate !== null && d.fleet.landRate! >= d.shell.landRate;
  // the newest day that closes n strict days in a row, with every later day still fleet-ok (the safety-net phase)
  let promotedAt = -1;
  for (let i = days.length - 1; i >= n - 1; i -= 1) {
    if (!days.slice(i + 1).every(fleetOk)) break;
    if (days.slice(i - n + 1, i + 1).every(strict)) { promotedAt = i; break; }
  }
  if (promotedAt < 0) {
    let run = 0;
    for (let i = days.length - 1; i >= 0 && strict(days[i]!); i -= 1) run += 1;
    return { stage: 'both-live', why: `fleet met the gate with both harvesters measured on ${run} of the last ${n} days` };
  }
  const after = days.slice(promotedAt + 1);
  let zero = 0;
  for (let i = after.length - 1; i >= 0 && after[i]!.shell.safetyNet === 0; i -= 1) zero += 1;
  if (zero >= r) return { stage: 'shell-retire-ready', why: `gate held ${n} days · then ${after.length} safety-net days, the last ${zero} with 0 picks — report to the crown before retiring` };
  return { stage: 'shell-safety-net-only', why: `gate held ${n} days · ${after.length} safety-net days so far (${zero} with 0 picks of ${r})` };
}

/** Daily summaries for the last `days` days ending at `now` (oldest first) — the input promotionVerdict reads. */
export function dailySummaries(rows: readonly HarvestRow[], now: number, days: number, p: HarvestRoutePolicy): HarvestSummary[] {
  const DAY = 24 * 60 * MIN;
  return Array.from({ length: days }, (_, k) => {
    const to = now - (days - 1 - k) * DAY;
    return summarizeHarvest(rows, to - DAY, to, p.fleetTtlMin);
  });
}

export function readHarvestRows(paths: HarvestPaths): HarvestRow[] {
  if (!existsSync(paths.ledger)) return [];
  const out: HarvestRow[] = [];
  for (const line of readFileSync(paths.ledger, 'utf8').split('\n')) {
    if (!line) continue;
    try { out.push(JSON.parse(line) as HarvestRow); } catch { /* a torn line is skipped */ }
  }
  return out;
}
