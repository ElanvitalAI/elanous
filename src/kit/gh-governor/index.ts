// Kit gh-governor — GH-BUDGET-GOVERNOR (0.3.39 P0 · 11-28 19:0x · 20:0x KST). The one gh door (src/git-fs/gh-cli.ts) asks this
// kit before and after every GitHub call: a global secondary-limit cooldown every caller honours (no retry storm), a per-actor
// GraphQL budget per rolling hour under a per-seat ceiling, reserved lanes (land graph · release graph) with a ledger, and (open-pr-snapshot.ts) one shared open-PR snapshot instead of N seats each
// paging the whole PR list. Numbers live in graphs/policies/gh-governor.yaml — this file holds none.
//
// Incident: `API rate limit already exceeded for user ID …` on GraphQL while `gh api rate_limit` showed ~4,600/5,000 left =
// the SECONDARY limit. Measured 20:0x (process sampling 2 s · 295 s): 56 full open-PR `--paginate --slurp` queries (body ⊕
// files(first:100) per PR) from 23 seat worker processes, 9 at the same instant; the land graph tick then failed (gh-error).
//
// 세 얼굴: 관측 = <stateRoot>/gh-governor/{cooldown.json · ledger/<yyyymmdd>.jsonl} ⊕ debug `gh.governor` events /
// 판단 근거 = the YAML (cooldown · budget) ⊕ the answer text GitHub gave (secondary / rate limit · Retry-After) /
// 수복과 인계 = the cooldown expires by itself (escalating on repeat hits) · a refusal names the git alternative.
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { appendFileSync, closeSync, existsSync, fstatSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { resolveCallerIdentity, type AllocEnv } from '../../allocation/identity.js';
import { effectiveInstanceRoot } from '../../instance/resolve.js';
import { withFileLockSync } from '../../storage/file-lock.js';
import { recordMemory, rememberTreatment } from '../immune/memory-ledger.js';
import { bucketOf, currentRateWindow, liveRateLimitFetch, markExhausted, rateGate, readRateWindowFile, restRoute, spentRestCounter, type RateWindow, type RateWindowPolicy } from './rate-window.js';

export interface GhGovernorPolicy {
  readonly landing?: { readonly spacingSec: number };
  readonly snapshot: {
    readonly ttlSec: number; readonly staleMaxSec: number; readonly waitForRefresherSec: number;
    readonly lockStaleSec: number; readonly failedRetrySec: number; readonly listLimit: number; readonly filesBatch: number; readonly mergeBatch: number; readonly mergeTimeoutSec: number;
    /** Newest open PRs a work pull reads right before a claim made on an old copy. */
    readonly claimRecheckLimit: number;
    /** WORK-NEXT-STALE-PR-SNAPSHOT-CLAIMABLE-ZERO: the work pull's last-file fallback age (0 / absent = off). */
    readonly workPullUnverifiedMaxSec?: number;
  };
  readonly cooldown: { readonly defaultSec: number; readonly maxSec: number; readonly escalateFactor: number; readonly escalateWindowSec: number; readonly graphqlBurstSec: number;
    /** GH-COOLDOWN-EARLY-RELEASE: a hold ends early for a counter that refilled after it began and has more than this left · absent = off. */
    readonly releaseRemainingMin?: number;
    /** GH-REST-REFUSAL-KEEPS-OTHER-ROUTES: the first rest of one refused route · how many routes in how long make a burst. */
    readonly routeFirstSec: number; readonly routeTogether: number; readonly routeTogetherSec: number };
  readonly budget: {
    readonly graphqlPerCallerPerHour?: Readonly<Record<string, number>>;
    readonly graphqlPerSeatPerHour: number; readonly overrides: Readonly<Record<string, number>>;
    /** GH-BUDGET-PER-ACTOR: the inner cap — one actor (governorActor) of a seat, per rolling hour. */
    readonly graphqlPerActorPerHour: number; readonly actorOverrides: Readonly<Record<string, number>>;
    /** LATEST-LOCAL-GIT-SOURCE safety net: global sum cap across every seat + reserved lane per rolling hour. */
    readonly graphqlGlobalPerHour: number;
    /** GH-BUDGET-DIRECT-LAND-GIT: slice of global cap reserved for land lanes (non-lane seats stop at global - reserve). */
    readonly landLaneReservePerHour?: number;
    /** GUARDIAN-SLOT-STALE-GH-BUDGET: a reserved lane may borrow the measured global headroom (global cap − global calls in the last
     *  hour) above this many calls kept for everyone else · absent = no borrowing (the lane's literal number is its wall). */
    readonly laneBorrowKeepPerHour?: number;
  };
  /** Local git single source of truth (LATEST-LOCAL-GIT-SOURCE · open-pr-snapshot.ts). */
  readonly localGitLatest: {
    readonly refreshIntervalSec: number; readonly staleMaxSec: number;
    readonly fetchTimeoutSec: number; readonly prRefPrefix: string;
    readonly retryBatchSize: number; readonly retryTimeoutSec: number;
    /** LAND-LOCAL-GIT-REFRESH-TIMEOUT: extra seconds the last good heads stay readable past stale_max_sec while the latest refresh
     *  attempt was a batch timeout that kept them (retainedHeads) — a slow fetch, not a failed one · absent = 0 (old behaviour). */
    readonly retainedGraceSec?: number;
  };
  /** Reserved lanes: an actor listed here is metered against its lane only — never the seat ceiling or the actor cap. */
  readonly lanes: readonly GhBudgetLane[];
  /** GH-QUOTA-BURN-1204: GitHub's own counter (rate-window.ts) · absent = no counter gate (older policy files). */
  readonly rateWindow?: RateWindowPolicy;
  /** MAIN-PROTECT-LAND-STAMP: the land train's status stamp (land-train-stamp.ts) · absent = no stamp, no guard. */
  readonly landTrainStamp?: { readonly context: string; readonly lanes: readonly string[] };
  /** GH-BYPASS-GAP-WATCH: 30-minute check comparing GitHub's spent count against the governor ledger. */
  readonly bypassGapWatch?: { readonly intervalMin: number; readonly gapThreshold: number; readonly owner: string };
}
export interface GhBudgetLane { readonly name: string; readonly actors: readonly string[]; readonly graphqlPerHour: number }

export const ghGovernorPolicyPath = (root = resolve(import.meta.dir, '../../..')): string => join(root, 'graphs', 'policies', 'gh-governor.yaml');

/** GH-SECOND-REST-BUCKET: the route patterns of the second REST counter · a list of valid regular expressions, else the policy is invalid. */
function secondRoutes(v: unknown): RegExp[] {
  if (!Array.isArray(v) || !v.length || v.some(s => typeof s !== 'string')) throw new Error('gh-governor policy: invalid rate_window.second_rest_routes');
  return v.map(s => new RegExp(s as string));
}

/** Parse the policy text. A missing / non-positive number throws (the caller decides what an unreadable policy means). */
export function parseGhGovernorPolicy(text: string): GhGovernorPolicy {
  const v = parse(text) as Record<string, Record<string, unknown>> | null;
  const num = (sec: string, key: string, min = 1): number => {
    const n = v?.[sec]?.[key];
    if (typeof n !== 'number' || !Number.isFinite(n) || n < min) throw new Error(`gh-governor policy: invalid ${sec}.${key}`);
    return n;
  };
  const callers: Record<string, number> = Object.create(null);
  const globalCap = () => num('budget', 'graphql_global_per_hour', 0);
  for (const [tag, value] of Object.entries(v?.budget?.graphql_per_caller_per_hour ?? {})) {
    if (!/^[a-z0-9_-]+$/.test(tag)) continue;
    callers[tag] = typeof value === 'number' && Number.isFinite(value)
      ? Math.floor(Math.max(0, Math.min(globalCap(), value))) : 0;
  }
  const rawOverrides = v?.budget?.overrides;
  const overrides: Record<string, number> = {};
  if (rawOverrides && typeof rawOverrides === 'object') {
    for (const [seat, n] of Object.entries(rawOverrides)) {
      if (typeof n !== 'number' || !Number.isFinite(n) || n < 0) throw new Error(`gh-governor policy: invalid budget.overrides.${seat}`);
      overrides[seat.toUpperCase()] = n;
    }
  }
  const actorOverrides: Record<string, number> = {};
  const rawActorOverrides = v?.budget?.actor_overrides;
  if (rawActorOverrides && typeof rawActorOverrides === 'object') {
    for (const [actor, n] of Object.entries(rawActorOverrides)) {
      if (!isActorKey(actor) || typeof n !== 'number' || !Number.isFinite(n) || n < 0) throw new Error(`gh-governor policy: invalid budget.actor_overrides.${actor}`);
      actorOverrides[actor] = n;
    }
  }
  const lanes: GhBudgetLane[] = [];
  const rawLanes = (v as Record<string, unknown> | null)?.lanes;
  if (rawLanes !== undefined && rawLanes !== null) {
    if (typeof rawLanes !== 'object' || Array.isArray(rawLanes)) throw new Error('gh-governor policy: invalid lanes');
    const seen = new Set<string>();
    for (const [name, raw] of Object.entries(rawLanes as Record<string, unknown>)) {
      const l = raw as { actors?: unknown; graphql_per_hour?: unknown } | null;
      const actors = l?.actors;
      const n = l?.graphql_per_hour;
      if (!Array.isArray(actors) || actors.length === 0 || !actors.every(a => typeof a === 'string' && isActorKey(a) && !seen.has(a))) throw new Error(`gh-governor policy: invalid lanes.${name}.actors`);
      if (typeof n !== 'number' || !Number.isFinite(n) || n < 0) throw new Error(`gh-governor policy: invalid lanes.${name}.graphql_per_hour`);
      for (const a of actors as string[]) seen.add(a);
      lanes.push({ name, actors: actors as string[], graphqlPerHour: n });
    }
  }
  const rawStamp = (v as Record<string, unknown> | null)?.land_train_stamp as { context?: unknown; lanes?: unknown } | null | undefined;
  let landTrainStamp: GhGovernorPolicy['landTrainStamp'];
  if (rawStamp !== undefined && rawStamp !== null) {
    const ctx = rawStamp.context;
    const ls = rawStamp.lanes;
    if (typeof ctx !== 'string' || !/^[A-Za-z0-9._/-]{1,100}$/.test(ctx)) throw new Error('gh-governor policy: invalid land_train_stamp.context');
    if (!Array.isArray(ls) || ls.length === 0 || !ls.every(n => typeof n === 'string' && lanes.some(l => l.name === n))) {
      throw new Error('gh-governor policy: invalid land_train_stamp.lanes (each must name a lane)');
    }
    landTrainStamp = { context: ctx, lanes: ls as string[] };
  }
  const prRefPrefix = (): string => {
    const raw = v?.local_git_latest?.pr_ref_prefix;
    if (typeof raw !== 'string' || !/^refs\/[A-Za-z0-9._/-]+$/.test(raw) || raw.endsWith('/')) {
      throw new Error('gh-governor policy: invalid local_git_latest.pr_ref_prefix');
    }
    return raw;
  };
  const localGitLatest = (): GhGovernorPolicy['localGitLatest'] => {
    const refreshIntervalSec = num('local_git_latest', 'refresh_interval_sec');
    const staleMaxSec = num('local_git_latest', 'stale_max_sec');
    const fetchTimeoutSec = num('local_git_latest', 'fetch_timeout_sec');
    const retryBatchSize = num('local_git_latest', 'retry_batch_size');
    const retryTimeoutSec = num('local_git_latest', 'retry_timeout_sec');
    if (!Number.isSafeInteger(retryBatchSize) || retryTimeoutSec <= fetchTimeoutSec) {
      throw new Error('gh-governor policy: retry_batch_size must be an integer and retry_timeout_sec must exceed fetch_timeout_sec');
    }
    const rawGrace = v?.local_git_latest?.retained_grace_sec;
    if (rawGrace !== undefined && (typeof rawGrace !== 'number' || !Number.isFinite(rawGrace) || rawGrace < 0)) {
      throw new Error('gh-governor policy: invalid local_git_latest.retained_grace_sec');
    }
    return {
      refreshIntervalSec, staleMaxSec, fetchTimeoutSec, retryBatchSize, retryTimeoutSec, prRefPrefix: prRefPrefix(),
      ...(rawGrace === undefined ? {} : { retainedGraceSec: rawGrace }),
    };
  };
  return {
    ...(v?.landing ? { landing: { spacingSec: Math.min(3600, Math.max(1, num('landing', 'spacing_sec', 0))) } } : {}),
    snapshot: {
      ttlSec: num('open_pr_snapshot', 'ttl_sec'), staleMaxSec: num('open_pr_snapshot', 'stale_max_sec'),
      waitForRefresherSec: num('open_pr_snapshot', 'wait_for_refresher_sec', 0), lockStaleSec: num('open_pr_snapshot', 'lock_stale_sec'), failedRetrySec: num('open_pr_snapshot', 'failed_retry_sec', 0),
      listLimit: num('open_pr_snapshot', 'list_limit'), filesBatch: num('open_pr_snapshot', 'files_batch'),
      mergeBatch: num('open_pr_snapshot', 'merge_batch'), mergeTimeoutSec: num('open_pr_snapshot', 'merge_timeout_sec'),
      claimRecheckLimit: num('open_pr_snapshot', 'claim_recheck_limit'),
      ...(v?.open_pr_snapshot?.work_pull_unverified_max_sec === undefined ? {} : { workPullUnverifiedMaxSec: num('open_pr_snapshot', 'work_pull_unverified_max_sec', 0) }),
    },
    cooldown: {
      defaultSec: num('cooldown', 'default_sec'), maxSec: num('cooldown', 'max_sec'),
      escalateFactor: num('cooldown', 'escalate_factor'), escalateWindowSec: num('cooldown', 'escalate_window_sec', 0),
      graphqlBurstSec: v?.cooldown?.graphql_burst_sec === undefined ? num('cooldown', 'default_sec') : num('cooldown', 'graphql_burst_sec'),
      // absent = one refused route is already a burst: every call rests, as before
      ...(v?.cooldown?.route_together === undefined ? { routeFirstSec: num('cooldown', 'default_sec'), routeTogether: 1, routeTogetherSec: 1 }
        : { routeFirstSec: num('cooldown', 'route_first_sec'), routeTogether: num('cooldown', 'route_together'), routeTogetherSec: num('cooldown', 'route_together_sec') }),
      ...(v?.cooldown?.release_remaining_min === undefined ? {} : { releaseRemainingMin: num('cooldown', 'release_remaining_min', 0) }),
    },
    budget: {
      graphqlPerSeatPerHour: num('budget', 'graphql_per_seat_per_hour', 0), overrides,
      graphqlPerActorPerHour: num('budget', 'graphql_per_actor_per_hour', 0), actorOverrides,
      graphqlGlobalPerHour: globalCap(), graphqlPerCallerPerHour: callers,
      ...(v?.budget?.land_lane_reserve_per_hour !== undefined ? { landLaneReservePerHour: num('budget', 'land_lane_reserve_per_hour', 0) } : {}),
      ...(v?.budget?.lane_borrow_keep_per_hour !== undefined ? { laneBorrowKeepPerHour: num('budget', 'lane_borrow_keep_per_hour', 0) } : {}),
    },
    localGitLatest: localGitLatest(),
    lanes,
    ...(landTrainStamp ? { landTrainStamp } : {}),
    ...(v?.rate_window ? { rateWindow: {
      refreshSec: num('rate_window', 'refresh_sec'), restReadFloor: num('rate_window', 'rest_read_floor', 0),
      graphqlReadFloor: num('rate_window', 'graphql_read_floor', 0),
      ...(v?.rate_window?.rest_pace_burst !== undefined ? { restPaceBurst: num('rate_window', 'rest_pace_burst', 0) } : {}),
      ...(v?.rate_window?.second_rest_routes !== undefined ? { secondRestRoutes: secondRoutes(v.rate_window.second_rest_routes) } : {}),
      ...(v?.rate_window?.second_rest_read_floor !== undefined ? { secondRestReadFloor: num('rate_window', 'second_rest_read_floor', 0) } : {}),
    } } : {}),
    ...(v?.bypass_gap_watch ? { bypassGapWatch: {
      intervalMin: num('bypass_gap_watch', 'interval_min', 1),
      gapThreshold: num('bypass_gap_watch', 'gap_threshold', 0),
      owner: typeof v.bypass_gap_watch.owner === 'string' && v.bypass_gap_watch.owner.trim() ? v.bypass_gap_watch.owner.trim() : 'OP',
    } } : {}),
  };
}

let memo: { path: string; mtimeMs: number; policy: GhGovernorPolicy | null } | null = null;
/** The live policy (re-read when the file changes) · null = unreadable / invalid → the door passes calls through unchanged. */
export function liveGhGovernorPolicy(path = ghGovernorPolicyPath()): GhGovernorPolicy | null {
  try {
    const mtimeMs = statSync(path).mtimeMs;
    if (memo && memo.path === path && memo.mtimeMs === mtimeMs) return memo.policy;
    let policy: GhGovernorPolicy | null = null;
    try { policy = parseGhGovernorPolicy(readFileSync(path, 'utf8')); } catch { policy = null; }
    memo = { path, mtimeMs, policy };
    return policy;
  } catch { return null; }
}

// ── Call classification ──────────────────────────────────────────────────────────────────────────────────────────────

export type GhCallKind = 'graphql' | 'rest' | 'meta';
export interface GhCallClass { readonly kind: GhCallKind; readonly write: boolean; readonly label: string;
  /** REST only: the normalized route (rate-window.ts restRoute) — it decides which of the two REST counters the call spends. */
  readonly route?: string;
  /** Paginated REST: open-PR lists can use a shared snapshot estimate; slurped pages carry their count in the output. */
  readonly pages?: { readonly size: number; readonly slug?: string; readonly unknown?: true; readonly slurped?: true } }

/** gh subcommands that never reach the API (or only the free rate_limit endpoint). */
const META_TOP = new Set(['auth', 'config', 'alias', 'completion', 'help', 'version', '--version', 'extension']);
/** gh top-level commands built on GraphQL (pr · issue · repo · label · project · search). The rest of gh uses REST. */
const GRAPHQL_TOP = new Set(['pr', 'issue', 'repo', 'label', 'project', 'search', 'discussion']);
/** Read-only subcommands of the GraphQL/REST top-level commands. */
const READ_SUB = new Set(['list', 'view', 'status', 'diff', 'checks', 'search', 'watch', 'download']);

function methodOf(args: readonly string[]): string | undefined {
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a === '--method' || a === '-X') return args[i + 1]?.toUpperCase();
    if (a.startsWith('--method=')) return a.slice(9).toUpperCase();
    if (/^-X.+/.test(a)) return a.slice(2).toUpperCase();
  }
  return undefined;
}
/** gh sends a POST when it is given fields or a body (`--input`) and no method. A POST read as a GET was answered from the read cache:
 *  the second `gh api …/pulls --input -` of 12-23 returned the first one's pull request and created nothing. */
const hasField = (args: readonly string[]): boolean => args.some(a => /^(-f|-F|--raw-field|--field|--input)(=|$)|^-[fF].+/.test(a));

/** `gh api` options whose value is the next argument, so that value is never read as the endpoint. */
const API_VALUE = new Set(['-R', '--repo', '-X', '--method', '-H', '--header', '-f', '-F', '--raw-field', '--field', '--input', '-q', '--jq', '-t', '--template', '-p', '--preview', '--cache', '--hostname']);

function openListPages(args: readonly string[], path: string): Pick<GhCallClass, 'pages'> {
  if (!args.includes('--paginate')) return {};
  const asked = new URLSearchParams([path.split('?')[1] ?? '', ...args.filter(a => /^(state|head|per_page)=/.test(a))].join('&'));
  const route = restRoute(path);
  if (route === 'pulls/:n/files' && args.includes('--slurp')) return { pages: { size: 100, unknown: true, slurped: true } };
  if (route !== 'pulls' || (asked.get('state') ?? 'open') !== 'open' || asked.has('head')) return { pages: { size: 100, unknown: true } };
  const slug = /repos\/([\w.-]+\/[\w.-]+)\/pulls/.exec(path)?.[1];
  return { pages: { size: Number(asked.get('per_page')) || 100, ...(slug ? { slug } : {}) } }; // not-policy: gh itself adds per_page=100 under --paginate (GH_DEBUG=api)
}

/** What one gh argv costs: GraphQL or REST, read or write. `api graphql` with a mutation counts as a write. */
export function classifyGhCall(args: readonly string[]): GhCallClass {
  const top = args[0] ?? '';
  if (!top || META_TOP.has(top)) return { kind: 'meta', write: false, label: top || '(none)' };
  if (top === 'api') {
    const endpoint = args.slice(1).find((a, i) => !a.startsWith('-') && !API_VALUE.has(args[i]!)) ?? '';
    const m = methodOf(args);
    if (/^\/?rate_limit$/.test(endpoint)) return { kind: 'meta', write: false, label: 'api rate_limit' };
    if (endpoint === 'graphql') {
      const query = args.find(a => /^query=/.test(a)) ?? '';
      // A body given by --input cannot be read here, so it may be a mutation, unless the method says it is a read.
      return { kind: 'graphql', write: /^query=\s*mutation\b/.test(query) || (m !== 'GET' && args.some(a => /^--input(=|$)/.test(a))), label: 'api graphql' };
    }
    // The endpoint as written, wherever the flags stand (`-X POST <endpoint>` · `--method GET -f a=b <endpoint>`).
    const path = /^(https?:\/\/[^/]+)?\/?(repos\/|user$)/.test(endpoint) ? endpoint : undefined;
    const write = m !== undefined ? m !== 'GET' && m !== 'HEAD' : hasField(args);
    return { kind: 'rest', write, label: 'api rest', ...(path ? { route: restRoute(path) } : {}), ...(write || !path ? {} : openListPages(args, path)) };
  }
  const sub = args[1] && !args[1].startsWith('-') ? args[1] : '';
  // GH-QUOTA-BURN-1204: `gh pr diff` is REST (GET /repos/…/pulls/N with a diff media type), not GraphQL — measured with GH_DEBUG=api.
  if (top === 'pr' && sub === 'diff') return { kind: 'rest', write: false, label: 'pr diff' };
  return { kind: GRAPHQL_TOP.has(top) ? 'graphql' : 'rest', write: !READ_SUB.has(sub), label: `${top}${sub ? ` ${sub}` : ''}` };
}

// ── Secondary-limit detection ───────────────────────────────────────────────────────────────────────────────────────

export interface RateLimitHit { readonly secondary: boolean; readonly retryAfterSec?: number; readonly text: string }

/** GitHub's own words for a limit hit (primary or secondary) in gh's stderr/stdout · null = no limit hit. */
export function detectRateLimit(output: string): RateLimitHit | null {
  const secondary = /secondary rate limit|abuse detection|exceeded a secondary/i.test(output);
  const primary = /API rate limit (already )?exceeded|rate limit exceeded|RESOURCE_LIMITS_EXCEEDED|HTTP 429|was submitted too quickly/i.test(output);
  if (!secondary && !primary) return null;
  const ra = /retry[- ]after[":=\s]+(\d{1,5})/i.exec(output);
  const line = output.split(/\r?\n/).find(l => /rate limit|abuse|too quickly|429/i.test(l)) ?? '';
  return { secondary, ...(ra ? { retryAfterSec: Number(ra[1]) } : {}), text: line.trim().slice(0, 200) };
}

// ── State: cooldown file · ledger ───────────────────────────────────────────────────────────────────────────────────

export interface GovernorDeps {
  readonly requireLedger?: boolean;
  readonly caller?: string;
  /** The program that asked, for the ledger only (`caller` has budgets of its own). */
  readonly by?: string;
  /** This call is one of a sample of 1/`of`. */
  readonly of?: number;
  readonly stateRoot: string;
  readonly now: () => number;
  /** The caller's seat — the outer ceiling (GH-BUDGET-GOVERNOR). */
  readonly seat: string;
  /** The caller's actor — the budget key (GH-BUDGET-PER-ACTOR · governorActor). Absent = the seat itself (`seat:<SEAT>`). */
  readonly actor?: string;
  readonly policy: GhGovernorPolicy;
  /** GH-QUOTA-BURN-1204: GitHub's own counter now (rate-window.ts) · absent = no counter gate (tests · older callers). */
  readonly rateWindow?: () => RateWindow | null;
  /** GH-QUOTA-BURN-1204: re-read GitHub's counter now (after a primary hit: the true reset time) · absent = keep the marked window. */
  readonly refreshRateWindow?: () => RateWindow | null | void;
  /** GH-COOLDOWN-EARLY-RELEASE: GitHub's counter, re-read through the free rate_limit endpoint at most once per refresh_sec per host. */
  readonly freshRateWindow?: () => RateWindow | null;
  /** GH-BYPASS-GAP-WATCH: inspect direct gh callers' parents and counts when a policy-exceeding gap is found. */
  readonly directGhCallers?: () => readonly { readonly parent: string; readonly count: number }[];
}

export interface Cooldown {
  readonly until: number; readonly at: number; readonly durationSec: number; readonly reason: string;
  /** Seat that first observed the limit response in this cooldown window. */
  readonly firstHitBy: string; readonly label: string; readonly hits: number;
  /** GraphQL only: this hold ran out and one call of this process is asking GitHub now; the others wait for its answer. */
  readonly probe?: number;
  /** The one call that asks (a process can have several running). */
  readonly probeId?: string;
}

export const governorHome = (stateRoot: string): string => join(stateRoot, 'gh-governor');
export const cooldownPath = (stateRoot: string): string => join(governorHome(stateRoot), 'cooldown.json');
/** GH-GRAPHQL-REFUSAL-KEEPS-REST: GitHub refused GraphQL alone while its counter still had calls. It holds GraphQL only. */
export const graphqlCooldownPath = (stateRoot: string): string => join(governorHome(stateRoot), 'cooldown-graphql.json');
/** GH-REST-REFUSAL-KEEPS-OTHER-ROUTES: GitHub refused one REST route while both counters had calls left. It holds that route only. */
export const routeCooldownPath = (stateRoot: string, route: string): string => join(governorHome(stateRoot), `cooldown-rest-${route.replace(/[^a-z0-9]+/giu, '-') || 'root'}.json`);
export const budgetSnapshotPath = (stateRoot: string): string => join(governorHome(stateRoot), 'budget-snapshot.json');
const ymd = (ms: number): string => new Date(ms).toISOString().slice(0, 10).replace(/-/g, '');
export const ledgerPath = (stateRoot: string, ms: number): string => join(governorHome(stateRoot), 'ledger', `${ymd(ms)}.jsonl`);

export interface GhBudgetSnapshot {
  readonly at: string;
  readonly globalUsed: number;
  readonly globalCap: number;
  readonly perSeatCap: number;
  readonly perActorCap: number;
}

function writeJsonAtomic(path: string, value: unknown): void {
  mkdirSync(join(path, '..'), { recursive: true });
  const tmp = `${path}.${process.pid}.${Math.floor(Math.random() * 1e9)}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(value)}\n`);
  renameSync(tmp, path);
}

function readCooldownFile(path: string): Cooldown | null {
  try {
    const c = JSON.parse(readFileSync(path, 'utf8')) as Partial<Cooldown> & { seat?: string };
    return typeof c.until === 'number' && typeof c.at === 'number' && typeof c.durationSec === 'number'
      ? { until: c.until, at: c.at, durationSec: c.durationSec, reason: String(c.reason ?? ''), firstHitBy: String(c.firstHitBy ?? c.seat ?? '?'), label: String(c.label ?? ''), hits: Number(c.hits ?? 1), ...(typeof c.probe === 'number' ? { probe: c.probe } : {}), ...(typeof c.probeId === 'string' ? { probeId: c.probeId } : {}) }
      : null;
  } catch { return null; }
}

/** A probe holds until it is answered (`until` = its longest time) or its process is gone. */
const holds = (c: Cooldown, now: number): boolean => c.until > now && (c.probe === undefined || pidRuns(c.probe));
const pidRuns = (pid: number): boolean => {
  try { process.kill(pid, 0); return true; } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code !== 'EPERM') return false;
    if (process.platform !== 'linux') return true;
    try { statSync(`/proc/${pid}`); return true; } catch { return false; }
  }
};

const REST_LEFT_MIN = 500; // not-policy: under this many REST calls left, a refusal holds every call
const SHARED_LIMIT = /secondary rate limit|abuse detection|too quickly|HTTP 429/i;
/** GitHub names its hourly limit. A refusal in any other words is not narrowed to one route. */
const HOURLY_LIMIT = /API rate limit (?:already )?exceeded/i;
/** GitHub's own words for the hourly GraphQL limit alone, not a burst limit. */
export const graphqlOwnLimit = (reason: string): boolean => /^GraphQL: API rate limit/i.test(reason) && !SHARED_LIMIT.test(reason);

/** The cooldown in force now for calls of `kind` · null = none (expired or absent). Without a kind: the one that holds every call. */
export function activeCooldown(d: Pick<GovernorDeps, 'stateRoot' | 'now'>, kind?: 'rest' | 'graphql', route?: string): Cooldown | null {
  const all = readCooldownFile(cooldownPath(d.stateRoot)), own = kind === 'graphql' ? readCooldownFile(graphqlCooldownPath(d.stateRoot))
    : kind === 'rest' && route !== undefined ? readCooldownFile(routeCooldownPath(d.stateRoot, route)) : null;
  // A build before GH-GRAPHQL-REFUSAL-KEEPS-REST writes GitHub's GraphQL refusal into the shared file. Hosts and callers do not change builds
  // at the same moment (12-23 10:03: one such row stopped REST for 8 minutes with 4,979 calls left), so it is read as what GitHub said.
  // Any other reason, and a REST counter that is low or unread, still holds every call.
  const on = [all && kind !== 'graphql' && graphqlOwnLimit(all.reason) && (readRateWindowFile(d.stateRoot)?.core?.remaining ?? 0) >= REST_LEFT_MIN ? null : all, own].filter((c): c is Cooldown => !!c && holds(c, d.now()));
  return on.sort((a, b) => b.until - a.until)[0] ?? null;
}

/** GraphQL answers nobody now while REST may: GitHub refused it, one call is asking again, or its counter is at the read floor. */
export function graphqlRests(d: GovernorDeps): boolean {
  const hold = readCooldownFile(graphqlCooldownPath(d.stateRoot));
  if (hold && holds(hold, d.now())) return true;
  if (!d.rateWindow || !d.policy.rateWindow) return false;
  try { return rateGate(d.rateWindow(), 'graphql', false, d.now(), d.policy.rateWindow).hold; } catch { return false; }
}

const graphqlHold = <T>(d: Pick<GovernorDeps, 'stateRoot'>, act: (path: string, hold: Cooldown) => T, none: T): T => {
  const path = graphqlCooldownPath(d.stateRoot);
  if (!existsSync(path)) return none;
  return withFileLockSync(`${path}.lock`, () => { const hold = readCooldownFile(path); return hold ? act(path, hold) : none; }, { breakDeadHolder: true });
};

/** The probe each running call took. */
const probeIds = new WeakMap<GhCallClass, string>();
/** The hold ran out: the first caller takes the probe; everyone else waits until GitHub answered it. A probe that hangs longer than
 *  `max_sec` is given up: the next caller asks instead, and the late answer of the old one no longer changes the hold. */
const takeGraphqlProbe = (d: Pick<GovernorDeps, 'stateRoot' | 'now' | 'policy'>, c: GhCallClass): boolean => graphqlHold(d, (path, hold) => {
  if (holds(hold, d.now())) return false;
  const probeId = randomUUID();
  writeJsonAtomic(path, { ...hold, until: d.now() + d.policy.cooldown.maxSec * 1000, probe: process.pid, probeId });
  probeIds.set(c, probeId);
  return true;
}, true);

/** A GraphQL call ended without a refusal. Answered: the hold is forgotten. Failed for another reason: the next caller probes. A hold that
 *  still runs stays: it is a newer refusal, or the probe of another call. */
function endGraphqlHold(d: Pick<GovernorDeps, 'stateRoot' | 'now'>, c: GhCallClass, answered: boolean): void {
  try { graphqlHold(d, (path, hold) => {
    const mine = hold.probeId !== undefined && hold.probeId === probeIds.get(c);
    if (!mine && holds(hold, d.now())) return;
    if (answered) rmSync(path, { force: true });
    else if (mine) writeJsonAtomic(path, { ...hold, probe: undefined, probeId: undefined, until: d.now() });
  }, undefined); } catch { /* the hold runs out by itself */ }
}

/** Refusals of several routes at about the same time are a burst of the whole account, whatever its words. */
function routesTogether(d: GovernorDeps, route: string): boolean {
  const p = d.policy.cooldown, mine = routeCooldownPath(d.stateRoot, route), home = governorHome(d.stateRoot);
  let names: string[] = [];
  try { names = readdirSync(home).filter(n => n.startsWith('cooldown-rest-') && n.endsWith('.json')); } catch { return false; }
  const others = names.filter(n => join(home, n) !== mine).filter(n => { const c = readCooldownFile(join(home, n)); return !!c && d.now() - c.at <= p.routeTogetherSec * 1000; });
  return others.length + 1 >= p.routeTogether;
}

/** Both hourly REST counters were read just now and have calls left. Anything unread is no proof. */
const restHasCalls = (w: RateWindow | null, now: number, refreshSec: number): boolean =>
  !!w && now - w.at <= refreshSec * 1000 && (w.core?.remaining ?? 0) >= REST_LEFT_MIN
  && w.core2At !== undefined && now - w.core2At <= refreshSec * 1000 && (w.core2?.remaining ?? 0) >= REST_LEFT_MIN;

/** Record a limit hit: Retry-After when GitHub gave one, else the default; a repeat hit soon after the last one escalates. */
/** `route` = GitHub refused this REST route with calls left on both counters (12-23 16:02: one refused `pulls/:n/files` stopped every
 *  GitHub call for 8 minutes with 4,983 and 4,997 calls left): only this route rests. */
export function noteRateLimit(d: GovernorDeps, hit: RateLimitHit, label: string, kind?: 'rest' | 'graphql', route?: string): Cooldown {
  // The user's GraphQL limit («API rate limit already exceeded for user ID …») says nothing about REST: 12-23 09:11 and 09:13 one refused
  // `pr view` held REST too for 2 and 4 minutes, with 4,219 REST calls left, and every review stopped. A secondary limit holds all.
  const alone = !hit.secondary && !SHARED_LIMIT.test(hit.text), 
    ownRoute = alone && HOURLY_LIMIT.test(hit.text) && kind === 'rest' && route !== undefined && !routesTogether(d, route) ? route : undefined;
  const own = alone && kind === 'graphql' || ownRoute !== undefined;
  const path = ownRoute !== undefined ? routeCooldownPath(d.stateRoot, ownRoute) : own ? graphqlCooldownPath(d.stateRoot) : cooldownPath(d.stateRoot);
  mkdirSync(governorHome(d.stateRoot), { recursive: true });
  return withFileLockSync(`${path}.lock`, () => {
    const now = d.now();
    const prev = readCooldownFile(path);
    const p = d.policy.cooldown;
    // Still cooling: another caller's answer arrived late — keep the cooldown (no extension storm), count the hit.
    // Except a GraphQL refusal of an older build: this one holds every call, so its words replace it.
    const widens = !own && prev !== null && graphqlOwnLimit(prev.reason);
    if (prev && prev.until > now && !prev.probe && !widens) {
      const kept = { ...prev, hits: prev.hits + 1 };
      writeJsonAtomic(path, kept);
      return kept;
    }
    // GitHub names no release time for its own GraphQL refusal, so the hold is short and the next call is the probe: refused again = twice
    // as long, answered = the hold is forgotten (observeGhCall).
    const repeat = prev !== null && (prev.probe || now - prev.until <= p.escalateWindowSec * 1000);
    const base = hit.retryAfterSec ?? (repeat ? prev!.durationSec * p.escalateFactor : ownRoute !== undefined ? p.routeFirstSec : own ? p.graphqlBurstSec : p.defaultSec);
    const durationSec = Math.min(p.maxSec, Math.max(1, Math.round(base)));
    const reason = (hit.text || 'rate limit') + (kind ? quotaGap(d, kind, now) : '');
    const c: Cooldown = { until: Math.max(now + durationSec * 1000, widens ? prev!.until : 0), at: now, durationSec, reason, firstHitBy: d.seat, label, hits: 1 };
    writeJsonAtomic(path, c);
    return c;
  }, { breakDeadHolder: true });
}

/** `local` = gh stopped on this machine before any request (no checkout to name the repository · gh missing) — never budgeted.
 *  `cache` = the gh-proxy door answered an identical read from its shared cache (kit/gh-proxy/door.ts) — no GitHub call, never budgeted. */
export type LedgerOutcome = 'ok' | 'fail' | 'rate-limited' | 'cooldown' | 'budget' | 'cache' | 'local';
/** gh's own words for a stop before any request. Anything else (a network error, a timeout) may have reached GitHub and counts. */
const STOPPED_LOCALLY = /^(?:failed to run git: |no git remotes found|none of the git remotes configured for this repository point to a known GitHub host)|\bspawn(?:Sync)? \S*gh ENOENT\b/mu;
/** s = seat (outer ceiling) · a = actor (budget key · GH-BUDGET-PER-ACTOR · rows before it carry none = the seat) · ln = the
 *  reserved lane the actor belongs to (its rows never count against the seat). */
export interface LedgerRow {
  readonly caller?: string;
  /** The program that asked, only in sampled rows: such a row stands for `of` calls. */
  readonly by?: string; readonly of?: number;
  readonly event?: 'gh-budget-refused';
  readonly t: number; readonly s: string; readonly a?: string; readonly ln?: string;
  readonly k: GhCallKind; readonly w: 0 | 1; readonly l: string; readonly o: LedgerOutcome;
  /** REST rows: the normalized route · b = the call spent the second REST counter (GH-SECOND-REST-BUCKET). */
  readonly rt?: string; readonly b?: 'core2';
  /** Requests of this one call when more than one: the pages of an open-PR list, from the size of the shared list. */
  readonly n?: number;
  /** 1 = how many pages this paginated call read is not known. */
  readonly nu?: 1;
  /** rate-limited rows: GitHub's own words. */
  readonly x?: string;
}

export function appendLedger(d: Pick<GovernorDeps, 'stateRoot' | 'now' | 'requireLedger'>, row: Omit<LedgerRow, 't'>): void {
  const t = d.now();
  const p = ledgerPath(d.stateRoot, t);
  try { mkdirSync(join(p, '..'), { recursive: true }); appendFileSync(p, `${JSON.stringify({ t, ...row })}\n`); } catch (e) {
    if (d.requireLedger) throw new Error(`governor ledger write failed: ${e}`);
  }
}

const LEDGER_CHUNK = 1024 * 1024; // not-policy: read unit
const LEDGER_ORDER_SLACK_MS = 60_000; // not-policy: concurrent writers take their time stamp just before the append

/** The lines of an append-only day file that may be at or after `fromMs`, read back from its end (WORK-NEXT-LIGHT: a day file
 *  reaches 17 MB, and every governed call asks for the last hour only). */
function ledgerLinesFrom(path: string, fromMs: number): string[] {
  const fd = openSync(path, 'r');
  try {
    const parts: Buffer[] = [];
    for (let at = fstatSync(fd).size; at > 0;) {
      const n = Math.min(LEDGER_CHUNK, at);
      const buf = Buffer.alloc(n);
      let got = 0;
      while (got < n) { const r = readSync(fd, buf, got, n - got, at - n + got); if (r <= 0) break; got += r; }
      parts.unshift(buf.subarray(0, got));
      at -= n;
      // the first whole row of this part is already older than the window → everything before it is too
      const nl = buf.indexOf(10); const end = buf.indexOf(10, nl + 1); // not-policy: 10 = line feed
      if (nl < 0 || end < 0) continue;
      try { if ((JSON.parse(buf.toString('utf8', nl + 1, end)) as LedgerRow).t < fromMs - LEDGER_ORDER_SLACK_MS) break; } catch { /* torn line: read further back */ }
    }
    return Buffer.concat(parts).toString('utf8').split('\n');
  } finally { closeSync(fd); }
}

export function readLedgerWindow(stateRoot: string, fromMs: number, toMs: number): LedgerRow[] {
  const days = [...new Set([ledgerPath(stateRoot, fromMs), ledgerPath(stateRoot, toMs)])];
  const rows: LedgerRow[] = [];
  for (const p of days) {
    if (!existsSync(p)) continue;
    for (const line of ledgerLinesFrom(p, fromMs)) {
      if (!line) continue;
      try { const r = JSON.parse(line) as LedgerRow; if (r.t >= fromMs && r.t <= toMs) rows.push(r); } catch { /* torn line */ }
    }
  }
  return rows;
}

// Compare the latest sample to calls recorded during the same quota window, through the sample time.
function quotaGap(d: GovernorDeps, kind: 'rest' | 'graphql', now: number): string {
  const unavailable = ' · possible raw-gh bypass gap unavailable';
  try {
    const sample = d.rateWindow?.() ?? readRateWindowFile(d.stateRoot);
    const bucket = sample?.[kind === 'rest' ? 'core' : 'graphql'];
    if (!sample || !bucket) return unavailable;
    const reset = bucket.reset * 1000;
    const start = reset - 3_600_000;
    if (reset <= now || sample.at < start || sample.at > now) return unavailable;

    const rows = readLedgerWindow(d.stateRoot, start, sample.at)
      .filter(r => reachedGitHub(r, kind) && r.b !== 'core2');
    // A failed paginated request may have spent any number of pages, not just one.
    const unknown = rows.reduce((all, r) => all + (r.nu ?? 0), 0);
    if (unknown > 0) return `${unavailable} (모름 ${unknown}건)`;
    const sum = rows.reduce((all, r) => all + (r.n ?? 1), 0);
    const gap = Math.max(0, bucket.limit - bucket.remaining - sum);
    return ` · possible raw-gh bypass gap: ${gap} (ledger sum ${sum}, remaining ${bucket.remaining}/${bucket.limit})`;
  } catch { return unavailable; }
}

const bypassGapWatchPath = (stateRoot: string): string => join(governorHome(stateRoot), 'bypass-gap-watch.json');

function liveDirectGhCallers(): readonly { readonly parent: string; readonly count: number }[] {
  try {
    const res = spawnSync('ps', ['-eo', 'pid=,ppid=,comm=,args='], { encoding: 'utf8', timeout: 2000 });
    if (res.status !== 0 || !res.stdout) return [];
    const byPid = new Map<string, { ppid: string; comm: string; args: string }>();
    for (const line of res.stdout.split('\n')) {
      const m = line.trim().match(/^(\d+)\s+(\d+)\s+(\S+)\s*(.*)$/);
      if (m) byPid.set(m[1]!, { ppid: m[2]!, comm: m[3]!, args: m[4] ?? '' });
    }
    const counts = new Map<string, number>();
    for (const p of byPid.values()) {
      if (p.comm !== 'gh' && !/(?:^|\/)gh(?:\s|$)/.test(p.args)) continue;
      const parent = byPid.get(p.ppid);
      const name = parent ? (parent.args.match(/([A-Za-z0-9_.-]+\.(?:ts|mjs|js|sh|py))\b/)?.[1] ?? parent.comm) : '이름 모름';
      counts.set(name, (counts.get(name) ?? 0) + 1);
    }
    return [...counts.entries()].map(([parent, count]) => ({ parent, count })).sort((a, b) => b.count - a.count || a.parent.localeCompare(b.parent));
  } catch { return []; }
}

/** GH-BYPASS-GAP-WATCH: every interval_min (30m) compare GitHub's spent count against the governor ledger;
 *  if the gap exceeds gap_threshold, raise one incident per unresolved cause with direct-gh caller parents & counts (or 이름 모름). */
export function watchGhBypassGap(d: GovernorDeps, opts: { force?: boolean } = {}): { checked: boolean; incidents: string[] } {
  const watch = d.policy.bypassGapWatch;
  if (!watch) return { checked: false, incidents: [] };
  const now = d.now();
  const statePath = bypassGapWatchPath(d.stateRoot);
  if (!opts.force && existsSync(statePath)) {
    try {
      const prev = JSON.parse(readFileSync(statePath, 'utf8')) as { lastCheckedAt?: number };
      if (typeof prev.lastCheckedAt === 'number' && now - prev.lastCheckedAt < watch.intervalMin * 60_000) {
        return { checked: false, incidents: [] };
      }
    } catch { /* unreadable state file: recheck */ }
  }
  const sample = d.rateWindow?.() ?? readRateWindowFile(d.stateRoot);
  if (!sample) return { checked: false, incidents: [] };
  writeJsonAtomic(statePath, { lastCheckedAt: now });
  const incident = require('../incident/index.js') as typeof import('../incident/index.js');
  const { policy } = incident.loadIncidentPolicy();
  if (!policy) return { checked: true, incidents: [] };
  const io = { stateRoot: d.stateRoot, policy };
  const existing = incident.readIncidents(io).filter(r => r.key.startsWith('gh-bypass-gap:'));
  const raisedKeys: string[] = [];
  for (const kind of ['rest', 'graphql'] as const) {
    const bucket = sample[kind === 'rest' ? 'core' : 'graphql'];
    if (!bucket) continue;
    const reset = bucket.reset * 1000, start = reset - 3_600_000;
    if (reset <= now || sample.at < start || sample.at > now) continue;
    const rows = readLedgerWindow(d.stateRoot, start, sample.at).filter(r => reachedGitHub(r, kind) && r.b !== 'core2');
    if (rows.some(r => (r.nu ?? 0) > 0)) continue;
    const sum = rows.reduce((all, r) => all + (r.n ?? 1), 0);
    const gap = Math.max(0, bucket.limit - bucket.remaining - sum);
    const prefix = `gh-bypass-gap:${kind}:`;
    if (gap <= watch.gapThreshold) {
      for (const row of existing) {
        if (row.key.startsWith(prefix) && row.state !== 'resolved') {
          incident.resolve(io, row.key, { by: 'GH-GOVERNOR', why: `${kind} bypass gap ${gap} <= ${watch.gapThreshold}` }, new Date(now));
        }
      }
      continue;
    }
    const callers = [...(d.directGhCallers?.() ?? liveDirectGhCallers())]
      .filter(c => c.count > 0 && c.parent.trim())
      .sort((a, b) => b.count - a.count || a.parent.localeCompare(b.parent));
    const cause = callers.length ? callers[0]!.parent : 'unknown';
    const key = `${prefix}${cause}`;
    const whoText = callers.length
      ? callers.map(c => `${c.parent} ×${c.count}`).join(', ')
      : `이름 모름 · 차이 ${gap}`;
    const detail = `${kind} bypass gap ${gap} (> ${watch.gapThreshold}): ${whoText} (ledger sum ${sum}, remaining ${bucket.remaining}/${bucket.limit})`;
    const res = incident.raise(io, {
      key, owner: watch.owner, by: 'GH-GOVERNOR', detail,
      evidence: { kind, gap, sum, remaining: bucket.remaining, limit: bucket.limit, callers },
    }, new Date(now));
    if (res.incident) {
      raisedKeys.push(key);
      try {
        const { openMsgStore } = require('../../msg/msg-store.js') as typeof import('../../msg/msg-store.js');
        const { postIncidentMail } = require('../incident/live.js') as typeof import('../incident/live.js');
        mkdirSync(join(d.stateRoot, 'msg'), { recursive: true });
        const mail = openMsgStore(join(d.stateRoot, 'msg', 'messages.db'));
        try { postIncidentMail(mail, { from: 'GH-GOVERNOR', to: res.incident.owner, key: `incident:${key}:${res.incident.detectedAt}:0`, body: `[사건 ${key}] ${res.incident.meta.detail}`, meta: { incidentKey: key } }); }
        finally { mail.close(); }
      } catch { /* mail store optional in minimal test roots */ }
    }
  }
  return { checked: true, incidents: raisedKeys };
}

const reachedGitHub = (r: LedgerRow, kind: 'rest' | 'graphql'): boolean => r.k === kind && (r.o === 'ok' || r.o === 'fail' || r.o === 'rate-limited');
const lastHour = (d: Pick<GovernorDeps, 'stateRoot' | 'now'>): LedgerRow[] => { const now = d.now(); return readLedgerWindow(d.stateRoot, now - 3_600_000, now).filter(r => reachedGitHub(r, 'graphql')); };
/** The actor a ledger row is billed to (rows written before GH-BUDGET-PER-ACTOR carry no `a` = the seat itself). */
export const rowActor = (r: Pick<LedgerRow, 's' | 'a'>): string => r.a ?? seatActor(r.s);

/** GraphQL calls of this seat that reached GitHub in the last hour (refusals and reserved-lane rows do not count). */
export function graphqlUsedLastHour(d: Pick<GovernorDeps, 'stateRoot' | 'now'>, seat: string): number {
  return lastHour(d).filter(r => r.s === seat && !r.ln).length;
}

export interface GraphqlUse { readonly seat: number; readonly actor: number; readonly lane: number; readonly global: number; readonly nonLane: number }
/** One ledger read → this caller's counters for the last hour (seat ceiling · actor cap · lane · global sum · non-lane sum). */
export function graphqlUseLastHour(d: Pick<GovernorDeps, 'stateRoot' | 'now'>, who: GovernorWho): GraphqlUse {
  const rows = lastHour(d);
  let seat = 0; let actor = 0; let lane = 0; let nonLane = 0;
  for (const r of rows) {
    if (!r.ln) nonLane++;
    if (r.s === who.seat && !r.ln) seat++;
    if (rowActor(r) === who.actor && !r.ln) actor++;
    if (who.lane && r.ln === who.lane.name) lane++;
  }
  return { seat, actor, lane, global: rows.length, nonLane };
}

/**
 * GUARDIAN-SLOT-STALE-GH-BUDGET (12-18 13:54 KST: the land lane 1056/1200 → the land slot cap held at 1 «GitHub 예산 남은 몫 12%» while
 * the account had 4285/5000 left and the global ledger 2216/4000): the lane's literal number is a reservation, not the account. Its
 * wall in force = the literal ⊕ the measured global headroom (global cap − every call that reached GitHub in the last hour) above
 * `lane_borrow_keep_per_hour` kept for the other seats. Re-read on every call (rolling hour) — the borrow vanishes as the account
 * fills, and returns as it drains. The global cap still refuses first.
 */
export function laneCapNow(policy: Pick<GhGovernorPolicy, 'budget'>, lane: Pick<GhBudgetLane, 'graphqlPerHour'>, use: Pick<GraphqlUse, 'global'>): { cap: number; borrowed: number } {
  const keep = policy.budget.laneBorrowKeepPerHour;
  if (keep === undefined) return { cap: lane.graphqlPerHour, borrowed: 0 };
  const borrowed = Math.max(0, policy.budget.graphqlGlobalPerHour - use.global - keep);
  return { cap: lane.graphqlPerHour + borrowed, borrowed };
}

export const seatBudget = (policy: GhGovernorPolicy, seat: string): number => policy.budget.overrides[seat.toUpperCase()] ?? policy.budget.graphqlPerSeatPerHour;
export const actorBudget = (policy: GhGovernorPolicy, actor: string): number => policy.budget.actorOverrides[actor] ?? policy.budget.graphqlPerActorPerHour;

// ── Actor (GH-BUDGET-PER-ACTOR · 0.3.40 P1) ───────────────────────────────────────────────────────────────────────────
// 11-28 night: one pregate pump started from seats/OP spent OP's whole 300/h — the land graph and eln OP (same seat by cwd)
// were refused for the rest of the hour. The budget key is now the actor; the seat stays the outer ceiling.

/** The env an actor names itself in (kind:id · e.g. `graph:land-graph/<runId>` stamped by the graph runner on its cmd children). */
export const GH_ACTOR_ENV = 'ELANOUS_ACTOR';
const ACTOR_KIND = /^[a-z][a-z0-9-]{0,31}$/;
const ACTOR_ID = /^[A-Za-z0-9][A-Za-z0-9._@/:+-]{0,159}$/;
/** A well-formed actor key: `<kind>:<id>` (kind lower-case word · id without spaces). */
export function isActorKey(v: string): boolean {
  const i = v.indexOf(':');
  return i > 0 && ACTOR_KIND.test(v.slice(0, i)) && ACTOR_ID.test(v.slice(i + 1));
}
export const seatActor = (seat: string): string => seat === 'unattributed' ? 'unattributed' : `seat:${seat}`;
/** The actor key the graph runner stamps on every cmd child of one run: the graph id is the lane handle, the run id the actor. */
export const graphRunActor = (graphId: string, runId: string): string => `graph:${graphId}/${runId}`;
/** GRAPH-LAUNCHER-ACTOR: the runner keeps the launcher's own actor here before it stamps graphRunActor, so node rights
 *  (kit/ops-work step) still see who launched the run (land-train · OP …) — the gh budget keeps the run actor. */
export const GRAPH_LAUNCHER_ENV = 'ELANOUS_GRAPH_LAUNCHER';

/** The budget key of this process: ELANOUS_ACTOR (a launcher named it) → the innermost non-seat identity link (loop agent ·
 *  graph run · capsule · TA card) → the els pane (the worker registry's pane id) → the seat → unattributed. Pure over (env, cwd). */
export function governorActor(env: AllocEnv = process.env, cwd: string = process.cwd()): string {
  const named = (env[GH_ACTOR_ENV] ?? '').trim();
  if (named) {
    if (isActorKey(named)) return named;
    if (ACTOR_ID.test(named) && !named.includes(':')) return `actor:${named}`;
  }
  const id = resolveCallerIdentity(env, cwd);
  const inner = [...id.chain].reverse().find(l => l.kind !== 'seat');
  if (inner) return `${inner.kind}:${inner.id}`;
  const pane = (env.ELANOUS_ELS_PANE ?? '').trim();
  if (pane && ACTOR_ID.test(pane)) return `pane:${pane}`;
  const seat = id.chain.find(l => l.kind === 'seat');
  return seat ? seatActor(seat.id) : 'unattributed';
}

/** The reserved lane of an actor: listed as is, or a run of a listed graph (`graph:<id>` matches `graph:<id>/<runId>`). */
export function laneOf(policy: GhGovernorPolicy, actor: string): GhBudgetLane | null {
  return policy.lanes.find(l => l.actors.some(a => actor === a || actor.startsWith(`${a}/`))) ?? null;
}

export interface GovernorWho { readonly seat: string; readonly actor: string; readonly lane: GhBudgetLane | null }
export function governorWho(d: GovernorDeps): GovernorWho {
  const actor = d.actor && isActorKey(d.actor) ? d.actor : seatActor(d.seat);
  return { seat: d.seat, actor, lane: laneOf(d.policy, actor) };
}
/** The who-fields of one ledger row. */
function callerTag(d: GovernorDeps): string | undefined {
  return d.caller ?? /^graph:([^/]+)/.exec(d.actor ?? '')?.[1];
}
export function ledgerWho(d: GovernorDeps): Pick<LedgerRow, 's' | 'a' | 'ln' | 'caller' | 'by' | 'of'> {
  const w = governorWho(d);
  const caller = callerTag(d);
  return { s: w.seat, a: w.actor, ...(caller ? { caller } : {}), ...(d.by ? { by: d.by } : {}), ...(d.of ? { of: d.of } : {}), ...(w.lane ? { ln: w.lane.name } : {}) };
}

/** The budget key of this process: its seat (ELANOUS_TRACK · ELANOUS_SEAT · cwd seats/<X> · COORD_ID), else the principal. */
export function governorSeat(env: AllocEnv = process.env, cwd: string = process.cwd()): string {
  const id = resolveCallerIdentity(env, cwd);
  const seat = id.chain.find(l => l.kind === 'seat');
  return seat ? seat.id : id.kind === 'unattributed' ? 'unattributed' : `${id.kind}:${id.id}`;
}

/** The governor of this process (live policy · instance state root · caller seat) · null = policy unreadable → pass-through.
 *  Shared by the gh gateway (git-fs/gh-cli.ts) and the gh-proxy shim door (kit/gh-proxy/door.ts). */
export function liveGhGovernorDeps(): GovernorDeps | null {
  const policy = liveGhGovernorPolicy();
  if (!policy) return null;
  try {
    const stateRoot = effectiveInstanceRoot();
    const rw = policy.rateWindow;
    // The doors only READ the window file (no extra GitHub call per gh call); the open-PR snapshot reader (open-pr-pages.ts) and a
    // primary hit refresh it.
    return { stateRoot, now: Date.now, seat: governorSeat(), actor: governorActor(), policy,
      ...(rw ? { rateWindow: () => readRateWindowFile(stateRoot),
        refreshRateWindow: () => currentRateWindow(stateRoot, Date.now(), rw, liveRateLimitFetch, true),
        freshRateWindow: () => currentRateWindow(stateRoot, Date.now(), rw, liveRateLimitFetch) } : {}) };
  } catch { return null; }
}

// ── The door's decision ─────────────────────────────────────────────────────────────────────────────────────────────

/** Exit code of a governed refusal (EX_TEMPFAIL): the caller may retry after the named time. */
export const GOVERNOR_EXIT = 75;
/** Env marker on every gh child a governed door spawns (git-fs/gh-cli.ts · kit/gh-proxy/door.ts): the PATH shim
 *  (bin/gh-shim/gh) seeing it execs the real gh at once — one call is governed once, and the shim can never loop. */
export const GH_DOOR_ENV = 'ELN_GH_DOOR';
export const GIT_ALTERNATIVES = 'git ls-remote origin refs/pull/<N>/head (PR head) · git log origin/main --grep "(#<N>)" (착지 감지) · eln work next (공유 열린 PR 스냅숏)';

export type Preflight = { readonly allow: true } | { readonly allow: false; readonly outcome: 'cooldown' | 'budget'; readonly message: string };

const clock = (ms: number): string => new Date(ms).toISOString().slice(11, 19) + 'Z';

function ledgerRouteAndBucket(
  d: Pick<GovernorDeps, 'policy' | 'rateWindow'>,
  c: Pick<GhCallClass, 'kind' | 'route'>,
  win?: RateWindow | null,
): { readonly rt?: string; readonly b?: 'core2' } {
  if (c.kind === 'meta') return c.route !== undefined ? { rt: c.route } : {};
  let which = bucketOf(c.kind, c.route, d.policy.rateWindow, win);
  if (win === undefined) {
    try { which = bucketOf(c.kind, c.route, d.policy.rateWindow, d.rateWindow?.()); } catch { /* the policy list alone */ }
  }
  return {
    ...(c.route !== undefined ? { rt: c.route } : {}),
    ...(which === 'core2' ? { b: 'core2' as const } : {}),
  };
}

// Reserve before spawn under a short cross-process lock. Completion rows alone miss simultaneous
// starts and children that exit before observation. A reservation ages out even after a crash.
export function reserveCallerRead(d: GovernorDeps, c: GhCallClass): Preflight {
  const caller = callerTag(d);
  const caps = d.policy.budget.graphqlPerCallerPerHour;
  if (!caller || !caps || !Object.hasOwn(caps, caller) || c.kind !== 'graphql' || c.write) return { allow: true };
  const cap = caps[caller]!;
  const file = join(governorHome(d.stateRoot), 'callers', encodeURIComponent(caller) + '.json');
  let reason: string;
  try {
    mkdirSync(join(file, '..'), { recursive: true });
    const used = withFileLockSync(file + '.lock', () => {
      const now = d.now();
      const starts: number[] = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : [];
      const active = starts.filter(t => t > now - 3_600_000);
      if (active.length >= cap) return active.length;
      writeJsonAtomic(file, [...active, now]);
      return null;
    });
    if (used === null) return { allow: true };
    reason = `GraphQL budget ${used}/${cap} per hour`;
  } catch {
    reason = 'caller budget unavailable';
  }
  appendLedger(d, { ...ledgerWho(d), caller, event: 'gh-budget-refused', k: c.kind, w: 0, l: c.label, ...ledgerRouteAndBucket(d, c), o: 'budget' });
  return { allow: false, outcome: 'budget', message: `[gh-governor] REFUSED ${c.label} · ${caller} ${reason} · use the shared open PR snapshot` };
}

/** Before one gh call: cooldown (every caller, read or write) → budget (reads only: the reserved lane, else the actor cap
 *  then the seat ceiling). Writes the ledger row of a refusal. */
export function preflightGhCall(d: GovernorDeps, c: GhCallClass): Preflight {
  const gate = checkGhLimits(d, c);
  return gate.allow ? reserveCallerRead(d, c) : gate;
}

// A shared reset is one treatment even when many seats encounter the hold.
// Memory is advisory: a broken receipt must never reopen the exhausted bucket.
function recordGraphqlHold(d: GovernorDeps, reset: number): void {
  const path = join(governorHome(d.stateRoot), 'graphql-hold.json');
  try {
    mkdirSync(governorHome(d.stateRoot), { recursive: true });
    withFileLockSync(path + '.lock', () => {
      if (existsSync(path) && readFileSync(path, 'utf8').trim() === String(reset)) return;
      const antigen = 'gh.graphql-quota';
      const target = 'graphql';
      recordMemory(rememberTreatment({
        signature: { zone: 'pr', antigen, cause: 'exhausted', target },
        treatment: { action: 'defer-graphql', undo: 'resume-at-reset', target },
        reason: `GraphQL quota exhausted until ${new Date(reset * 1000).toISOString()}`,
      }, { at: new Date(d.now()).toISOString(), eventId: `${antigen}:${reset}`, result: 'success' }), d.stateRoot);
      writeJsonAtomic(path, reset);
    }, { breakDeadHolder: true });
  } catch { /* The governor ledger still records the hold. */ }
}

function graphqlRateError(output: string): RateLimitHit | null {
  // gh joins stderr and stdout. Only trust an error envelope, never quoted PR content.
  for (const line of output.split(/\r?\n/)) {
    if (!line.includes('RATE_LIMITED')) continue;
    try {
      const { errors } = JSON.parse(line);
      if (Array.isArray(errors) && errors.some(e => e?.type === 'RATE_LIMITED' || e?.extensions?.code === 'RATE_LIMITED')) {
        return { secondary: false, text: 'GraphQL RATE_LIMITED' };
      }
    } catch { /* ordinary stderr */ }
  }
  return null;
}

/**
 * GH-COOLDOWN-EARLY-RELEASE (12-23 05:00:28Z): a REST refusal held every caller 4 minutes while `rate_limit` already showed REST 4,993
 * and GraphQL 4,678 left. A hold ends early for one call when the counter that call spends was read after the hold began, started a new
 * hour after it (GitHub's reset − 1 h), and has more than release_remaining_min left. A burst hold whose counter never refilled stays,
 * and a secondary limit stays: `rate_limit` does not show that one. The file is not touched: the other kind still sees its hold.
 */
export function cooldownRefilled(d: Pick<GovernorDeps, 'now' | 'policy' | 'freshRateWindow'>, c: GhCallClass, cool: Cooldown): boolean {
  const min = d.policy.cooldown.releaseRemainingMin;
  if (min === undefined || !d.freshRateWindow || c.kind === 'meta' || SHARED_LIMIT.test(cool.reason)) return false;
  let w: RateWindow | null = null;
  try { w = d.freshRateWindow(); } catch { return false; }
  const b = w?.[bucketOf(c.kind, c.route, d.policy.rateWindow, w)];
  return !!w && !!b && w.at > cool.at && b.reset * 1000 > d.now() && b.reset * 1000 - 3_600_000 > cool.at && b.remaining > min;
}

// An unread counter is not evidence of exhaustion or of a burst. Keep a bucket-local hold
// until a later counter read answers; serialize rechecks so concurrent callers do not stampede.
function unknownCounterPath(d: GovernorDeps, which: string): string {
  return join(governorHome(d.stateRoot), `unknown-${which}.json`);
}
function refreshCounter(d: GovernorDeps, which: 'core' | 'core2' | 'graphql'): boolean {
  try {
    if (!d.refreshRateWindow) return false;
    const result = d.refreshRateWindow();
    return result === undefined || (!!result?.[which] && (which !== 'core2' || (result.core2At ?? 0) >= d.now() - (d.policy.rateWindow?.refreshSec ?? 0) * 1000));
  } catch { return false; }
}

/** Proxy cache hits pay no caller budget. The proxy reserves only at a cache miss. */
export function checkGhLimits(d: GovernorDeps, c: GhCallClass): Preflight {
  if (c.kind === 'meta') return { allow: true };
  const cool = activeCooldown(d, c.kind, c.route);
  if (cool && !cooldownRefilled(d, c, cool)) {
    appendLedger(d, { ...ledgerWho(d), k: c.kind, w: c.write ? 1 : 0, l: c.label, ...ledgerRouteAndBucket(d, c), o: 'cooldown' });
    return { allow: false, outcome: 'cooldown', message: `[gh-governor] SKIPPED ${c.label} · GitHub cooldown until ${clock(cool.until)} (${Math.ceil((cool.until - d.now()) / 1000)}s left · ${cool.reason || 'rate limit'} · first observed by ${cool.firstHitBy} at ${clock(cool.at)}) — retry after cooldown · alternatives: ${GIT_ALTERNATIVES}` };
  }
  // GH-QUOTA-BURN-1204: GitHub's own counter first — an exhausted kind holds every call (read and write) until its reset; at the
  // read floor reads hold and writes keep the rest. Every caller (lane · seat · unattributed) obeys: the account is one.
  if (d.rateWindow && d.policy.rateWindow) {
    let w: RateWindow | null = null;
    try { w = d.rateWindow(); } catch { w = null; }
    const which = bucketOf(c.kind, c.route, d.policy.rateWindow, w);
    const unknown = unknownCounterPath(d, which);
    if (existsSync(unknown)) {
      const held = withFileLockSync(unknown + '.lock', () => {
        if (!existsSync(unknown)) return false;
        let at = d.now();
        try { at = JSON.parse(readFileSync(unknown, 'utf8')).at; } catch { /* keep holding */ }
        if (d.now() - at >= d.policy.rateWindow!.refreshSec * 1000) {
          if (refreshCounter(d, which)) { rmSync(unknown, { force: true }); return false; }
          writeJsonAtomic(unknown, { at: d.now() });
        }
        return true;
      }, { breakDeadHolder: true });
      if (held) {
        appendLedger(d, { ...ledgerWho(d), k: c.kind, w: c.write ? 1 : 0, l: c.label, o: 'cooldown' });
        return { allow: false, outcome: 'cooldown', message: `[gh-governor] HOLD ${c.label} · GitHub ${which} quota unknown; counter recheck pending · alternatives: ${GIT_ALTERNATIVES}` };
      }
      try { w = d.rateWindow(); } catch { w = null; }
    }
    const gate = rateGate(w, c.kind, c.write, d.now(), d.policy.rateWindow, c.route);
    if (gate.hold) {
      if (c.kind === 'graphql' && w?.graphql && gate.outcome === 'cooldown') recordGraphqlHold(d, w.graphql.reset);
      appendLedger(d, { ...ledgerWho(d), k: c.kind, w: c.write ? 1 : 0, l: c.label, ...ledgerRouteAndBucket(d, c, w), o: gate.outcome });
      return { allow: false, outcome: gate.outcome, message: `[gh-governor] HOLD ${c.label} · ${gate.what} · alternatives: ${GIT_ALTERNATIVES}` };
    }
  }
  // An unattributed caller (daemon · no seat) is metered, never refused — the allocation identity rule (allocation/identity.ts) —
  // unless it is a reserved-lane actor (it then has its own lane number). A lane actor is never refused by a seat or actor cap.
  const who = governorWho(d);
  if (c.kind === 'graphql' && !c.write) {
    const use = graphqlUseLastHour(d, who);
    const refuse = (what: string): Preflight => {
      appendLedger(d, { ...ledgerWho(d), k: c.kind, w: 0, l: c.label, ...ledgerRouteAndBucket(d, c), o: 'budget' });
      return { allow: false, outcome: 'budget', message: `[gh-governor] REFUSED ${c.label} · ${what} per hour (graphs/policies/gh-governor.yaml) — 반복 조회 대신: ${GIT_ALTERNATIVES}` };
    };
    const globalCap = d.policy.budget.graphqlGlobalPerHour;
    if (use.global >= globalCap) return refuse(`global GraphQL budget ${use.global}/${globalCap}`);
    if (who.lane) {
      const wall = laneCapNow(d.policy, who.lane, use);
      if (use.lane >= wall.cap) return refuse(`lane ${who.lane.name} (${who.actor}) GraphQL budget ${use.lane}/${wall.cap}${wall.borrowed ? ` (${who.lane.graphqlPerHour} + borrowed ${wall.borrowed})` : ''}`);
    } else if (d.seat !== 'unattributed') {
      const reserve = d.policy.budget.landLaneReservePerHour ?? 0;
      if (reserve > 0 && globalCap > reserve) {
        const nonLaneCap = globalCap - reserve;
        if (use.nonLane >= nonLaneCap) {
          return refuse(`non-land GraphQL budget ${use.nonLane}/${nonLaneCap} (land-lane reserve ${reserve}/h)`);
        }
      }
      const actorCap = actorBudget(d.policy, who.actor);
      if (use.actor >= actorCap) return refuse(`actor ${who.actor} GraphQL budget ${use.actor}/${actorCap} (seat ${d.seat} ${use.seat}/${seatBudget(d.policy, d.seat)})`);
      const cap = seatBudget(d.policy, d.seat);
      if (use.seat >= cap) return refuse(`seat ${d.seat} GraphQL budget ${use.seat}/${cap}`);
    }
  }
  if (c.kind === 'graphql' && !takeGraphqlProbe(d, c)) {
    appendLedger(d, { ...ledgerWho(d), k: c.kind, w: c.write ? 1 : 0, l: c.label, ...ledgerRouteAndBucket(d, c), o: 'cooldown' });
    return { allow: false, outcome: 'cooldown', message: `[gh-governor] SKIPPED ${c.label} · another call is asking GitHub whether GraphQL answers again` };
  }
  return { allow: true };
}

/** TRIGGER-PRED-EXHAUSTION: write the rolling 1h global GraphQL usage snapshot for declarative `forecast` triggers. */
export function writeBudgetSnapshot(d: Pick<GovernorDeps, 'stateRoot' | 'now' | 'policy'>): GhBudgetSnapshot {
  const snap: GhBudgetSnapshot = {
    at: new Date(d.now()).toISOString(),
    globalUsed: lastHour(d).length,
    globalCap: d.policy.budget.graphqlGlobalPerHour,
    perSeatCap: d.policy.budget.graphqlPerSeatPerHour,
    perActorCap: d.policy.budget.graphqlPerActorPerHour,
  };
  writeJsonAtomic(budgetSnapshotPath(d.stateRoot), snap);
  return snap;
}

/** Count a slurped page array without treating malformed output as a precise observation. */
function slurpedPagesOf(output: string): number | undefined {
  try {
    const pages = JSON.parse(output) as unknown;
    return Array.isArray(pages) ? Math.max(1, pages.length) : undefined;
  } catch { return undefined; }
}

/** How many requests a paginated call took: slurped page arrays are exact; open-PR lists use their shared snapshot estimate. */
function requestsOf(d: Pick<GovernorDeps, 'stateRoot'>, c: GhCallClass): number {
  if (!c.pages || c.pages.unknown) return 1;
  try {
    const home = governorHome(d.stateRoot), own = c.pages.slug && `open-prs-${c.pages.slug.replace(/[^A-Za-z0-9._-]/g, '_')}.json`;
    const lists = own ? [own] : readdirSync(home).filter(f => /^open-prs-.*\.json$/.test(f));
    const [newest] = lists.map(f => join(home, f)).sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs);
    const { prs } = JSON.parse(readFileSync(newest!, 'utf8')) as { prs?: object };
    return Math.max(1, Math.ceil(Object.keys(prs ?? {}).length / c.pages.size));
  } catch { return 1; }
}

/** After one gh call that reached GitHub: the ledger row, and a limit hit → the global cooldown. Returns the hit, if any. */
export function observeGhCall(d: GovernorDeps, c: GhCallClass, r: { readonly exitCode: number; readonly output: string; readonly stdout?: string }): Cooldown | null {
  if (c.kind === 'meta') return null;
  const hit = r.exitCode === 0 ? null : detectRateLimit(r.output)
    ?? (c.kind === 'graphql' ? graphqlRateError(r.output) : null);
  let which = bucketOf(c.kind, c.route, d.policy.rateWindow);
  try { which = bucketOf(c.kind, c.route, d.policy.rateWindow, d.rateWindow?.()); } catch { /* the policy list alone */ }
  if (c.kind === 'graphql' && (!hit || hit.secondary || SHARED_LIMIT.test(hit.text))) endGraphqlHold(d, c, !hit && r.exitCode === 0);
  const exactPages = c.pages?.slurped && r.exitCode === 0 ? slurpedPagesOf(r.stdout ?? r.output) : undefined;
  const n = r.exitCode === 0 ? exactPages ?? requestsOf(d, c) : 1;
  const row = (b: string): void => appendLedger(d, { ...ledgerWho(d), k: c.kind, w: c.write ? 1 : 0, l: c.label, ...(c.route !== undefined ? { rt: c.route } : {}), ...(b === 'core2' ? { b } : {}), ...(n > 1 ? { n } : {}), ...(c.pages && (exactPages === undefined && (c.pages.unknown || r.exitCode !== 0)) ? { nu: 1 as const } : {}), ...(hit ? { x: hit.text } : {}),
    o: hit ? 'rate-limited' : r.exitCode === 0 ? 'ok' : STOPPED_LOCALLY.test(r.output) ? 'local' : 'fail' });
  const attributed = !!hit && !hit.secondary && !SHARED_LIMIT.test(hit.text) && c.kind === 'rest' && !!d.rateWindow && !!d.policy.rateWindow;
  if (!attributed) row(which); // a refused REST call is written below, with the counter that refused it
  try { watchGhBypassGap(d); } catch { /* gap watch never breaks a gh call */ }
  if (c.kind === 'graphql') {
    try { writeBudgetSnapshot(d); } catch { /* snapshot must never fail a gh call */ }
  }
  // GH-QUOTA-BURN-1204: a PRIMARY limit (the hourly quota, not the burst limit) holds only its own kind until GitHub's reset —
  // a 2-minute global cooldown would block the other kind and then let every caller walk back into the empty quota.
  if (hit && !hit.secondary && !SHARED_LIMIT.test(hit.text) && d.rateWindow && d.policy.rateWindow) {
    try {
      // Refresh before marking a primary counter empty. A positive GraphQL counter does not establish a shared limit.
      if (!refreshCounter(d, which)) {
        if (c.kind === 'rest') row(which);
        writeJsonAtomic(unknownCounterPath(d, which), { at: d.now() });
        return null;
      }
      let win: RateWindow | null = null;
      try { win = d.rateWindow(); } finally { if (c.kind === 'rest') row(spentRestCounter(win, c.route, d.now(), d.policy.rateWindow) ?? which); }
      if (c.kind === 'rest') {
        // GH-SECOND-REST-BUCKET: hold the counter that refused (and remember the route), never the whole door. Both were just read and have calls left: this route alone.
        const spent = spentRestCounter(win, c.route, d.now(), d.policy.rateWindow);
        if (!spent) return noteRateLimit(d, hit, c.label, c.kind, restHasCalls(win, d.now(), d.policy.rateWindow.refreshSec) ? c.route : undefined);
        markExhausted(d.stateRoot, spent, d.now(), spent === 'core2' ? c.route : undefined);
        return null;
      }
      const bucket = win?.graphql;
      if (bucket && bucket.remaining > 0 && bucket.reset * 1000 > d.now()) {
        // The refusal is real but its scope is unknown; preserve GitHub’s words so only evidence of a shared limit holds REST.
        return noteRateLimit(d, hit, c.label, c.kind);
      }
      const marked = markExhausted(d.stateRoot, 'graphql', d.now());
      if (marked.graphql) recordGraphqlHold(d, marked.graphql.reset);
      return null;
    } catch { /* fall back to the cooldown */ }
  }
  return hit ? noteRateLimit(d, hit, c.label, c.kind) : null;
}

export interface RawGhRun { readonly status: number | null; readonly stdout: Buffer; readonly stderr: Buffer }

/** One governed attempt: refuse (cooldown · budget) without spawning, else run and observe. `exec` is the real (or sim) gh. */
export function governGhRun(d: GovernorDeps | null, args: readonly string[], exec: () => RawGhRun): RawGhRun & { refused?: 'cooldown' | 'budget' } {
  if (!d) return exec();
  const c = classifyGhCall(args);
  const pre = preflightGhCall(d, c);
  if (!pre.allow) return { status: GOVERNOR_EXIT, stdout: Buffer.alloc(0), stderr: Buffer.from(`${pre.message}\n`), refused: pre.outcome };
  const out = exec();
  observeGhCall(d, c, { exitCode: out.status ?? 1, output: `${out.stderr.toString('utf8')}\n${out.stdout.length < 4096 ? out.stdout.toString('utf8') : ''}`, stdout: out.stdout.toString('utf8') });
  return out;
}

export async function governGhRunAsync(d: GovernorDeps | null, args: readonly string[], exec: () => Promise<RawGhRun>): Promise<RawGhRun & { refused?: 'cooldown' | 'budget' }> {
  if (!d) return exec();
  const c = classifyGhCall(args);
  const pre = preflightGhCall(d, c);
  if (!pre.allow) return { status: GOVERNOR_EXIT, stdout: Buffer.alloc(0), stderr: Buffer.from(`${pre.message}\n`), refused: pre.outcome };
  const out = await exec();
  observeGhCall(d, c, { exitCode: out.status ?? 1, output: `${out.stderr.toString('utf8')}\n${out.stdout.length < 4096 ? out.stdout.toString('utf8') : ''}`, stdout: out.stdout.toString('utf8') });
  return out;
}

/** Thrown by governed readers (snapshot · land graph) when the door refused: a skip, not a failure of the caller's logic. */
export class GhGovernorRefusal extends Error {
  readonly governor = true as const;
  constructor(readonly outcome: 'cooldown' | 'budget' | 'rate-limited', message: string) { super(message); this.name = 'GhGovernorRefusal'; }
}
export const isGovernorRefusal = (e: unknown): e is GhGovernorRefusal => !!e && typeof e === 'object' && (e as { governor?: unknown }).governor === true;
