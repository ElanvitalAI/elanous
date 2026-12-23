/**
 * LAND-DECIDE-FANOUT: maps per-PR landing fact collection onto GATE-DESK jobs (excluding fleet & HQ hosts),
 * while the HQ land tick performs only p0-first distribute/collect, pure `decide(facts)` reduce, and land submission.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { security4Hits } from '../judge-butler/done-when.js';
import { cancel, collect, launchKey, submit, TERMINAL, type DeskStore, type Job, type JobKinds, type JobStatus } from '../kit/gate-desk/index.js';
import type { OrgDeps } from '../org/org-map.js';
import type { SecurityReviewState } from './security-review-policy.js';
import type { ReviewAdmission } from './review-hold.js';
import type { LandDecidePolicy } from './train/plan.js';
import { isPriority } from './lane-order.js';
import type {
  BasePrInfo,
  BaselineDiff,
  Decision,
  Facts,
  Focused,
  LandDeps,
  PrInfo,
  Receipt,
  TerraReview,
} from './land-graph.js';

export const LAND_FACTS_SCHEMA = 1;
export const LAND_FACTS_KIND = 'land-facts';
export const LAND_FACTS_BY = 'land-graph-facts';
export const LAND_FACTS_BEGIN = '--- LAND-FACTS BEGIN ---';
export const LAND_FACTS_END = '--- LAND-FACTS END ---';
const FACTS_CACHE_FILE = 'facts-cache.json';

export interface CollectedPrFacts {
  readonly schema: 1;
  readonly pr: number;
  readonly head: string;
  readonly mainSha: string | null;
  readonly fp: string;
  readonly host?: string;
  readonly jobKey?: string;
  readonly receipt: Receipt | null;
  readonly olderReceiptHead: string | null;
  readonly focused: Focused | null;
  readonly hold: string | null;
  readonly security: string[];
  readonly terra?: TerraReview | null;
  readonly securityReview?: SecurityReviewState | null;
  readonly baselineDiff?: BaselineDiff | null;
  readonly basePr?: BasePrInfo | null;
  readonly reviewHold?: ReviewAdmission | null;
  readonly collectedAt: string;
  readonly git?: { readonly files: string[] };
}

export interface FactsCacheFile {
  readonly schema: 1;
  readonly updatedAt: string;
  readonly entries: Record<string, CollectedPrFacts>;
}

export interface FactsDeskJob {
  readonly key: string;
  readonly pr: number;
  readonly head: string;
  readonly fp: string;
  readonly p0: boolean;
  readonly status: JobStatus;
  readonly attempt: number;
  readonly rc: number | null;
  readonly host?: string;
  readonly why?: string;
  readonly facts?: CollectedPrFacts | null;
}

export interface FactsDeskSubmit {
  readonly pr: PrInfo;
  readonly fp: string;
  readonly mainSha: string | null;
  readonly p0: boolean;
  readonly baseSha?: string | null;
  readonly policy: LandDecidePolicy;
}

export interface FactsDesk {
  submit(req: FactsDeskSubmit): {
    key: string;
    reused: boolean;
    terminal: boolean;
    status: JobStatus;
    retryQueued?: boolean;
  };
  open(): ReadonlyArray<Pick<FactsDeskJob, 'key' | 'pr' | 'head' | 'fp' | 'p0'>>;
  collect(): FactsDeskJob[];
}

export interface FactsFanoutSummary {
  collected: number;
  submitted: number;
  reused: number;
  retried: number;
  pending: number;
  failed: number;
  p0First: number;
  reduced: number;
}

export const factsCacheKey = (pr: number, head: string, fp: string): string => `${pr}:${head}:${fp}`;

export function factsInputFingerprint(input: {
  readonly pr: Pick<PrInfo, 'number' | 'head'> & Partial<Pick<PrInfo, 'base'>>;
  readonly mainSha: string | null;
  readonly baseSha?: string | null;
  readonly metaHash: string;
  readonly receiptFp: string;
  readonly holdFp: string;
}): string {
  return createHash('sha256')
    .update(JSON.stringify(['land-facts', input.pr.number, input.pr.head, input.pr.base, input.mainSha, input.baseSha, input.metaHash, input.receiptFp, input.holdFp]))
    .digest('hex');
}

/** Partition PRs so p0 PRs come strictly first while preserving relative order inside each group. */
export function orderDecideFanout(prs: readonly PrInfo[], p0Pattern: RegExp): PrInfo[] {
  const p0: PrInfo[] = [];
  const normal: PrInfo[] = [];
  for (const pr of prs) {
    (isPriority(pr, p0Pattern) ? p0 : normal).push(pr);
  }
  return [...p0, ...normal];
}

function factsCachePath(stateRoot: string): string {
  return join(stateRoot, 'land-graph', FACTS_CACHE_FILE);
}

export function readFactsCache(stateRoot: string): FactsCacheFile {
  const p = factsCachePath(stateRoot);
  if (!existsSync(p)) return { schema: LAND_FACTS_SCHEMA, updatedAt: '', entries: {} };
  try {
    const parsed = JSON.parse(readFileSync(p, 'utf8')) as FactsCacheFile | null;
    if (!parsed || parsed.schema !== LAND_FACTS_SCHEMA || typeof parsed.entries !== 'object' || !parsed.entries) {
      return { schema: LAND_FACTS_SCHEMA, updatedAt: '', entries: {} };
    }
    return parsed;
  } catch {
    return { schema: LAND_FACTS_SCHEMA, updatedAt: '', entries: {} };
  }
}

export function writeFactsCache(stateRoot: string, file: FactsCacheFile): void {
  const dir = join(stateRoot, 'land-graph');
  mkdirSync(dir, { recursive: true });
  const target = factsCachePath(stateRoot);
  const tmp = `${target}.${process.pid}.tmp`;
  try {
    writeFileSync(tmp, JSON.stringify(file));
    renameSync(tmp, target);
  } finally {
    rmSync(tmp, { force: true });
  }
}

/** Construct the exact immutable `Facts` object used by pure `decide(facts)` from a worker's `CollectedPrFacts`. */
export function toDecideFacts(
  collected: CollectedPrFacts,
  ctx: {
    readonly pr: PrInfo;
    readonly hold: string | null;
    readonly basePr: BasePrInfo | null;
    readonly securityReview?: SecurityReviewState | null;
    readonly landedBefore: boolean;
    readonly cardSeat?: string;
    readonly org?: OrgDeps;
    readonly contractUnknown?: readonly string[];
  },
): Facts {
  const secRev = ctx.securityReview !== undefined ? ctx.securityReview : collected.securityReview;
  return {
    pr: collected.git ? { ...ctx.pr, files: collected.git.files } : ctx.pr,
    receipt: collected.receipt,
    olderReceiptHead: collected.olderReceiptHead,
    focused: collected.focused,
    hold: ctx.hold,
    security: collected.security,
    ...(collected.terra !== undefined ? { terra: collected.terra } : {}),
    ...(secRev ? { securityReview: secRev } : {}),
    ...(collected.baselineDiff ? { baselineDiff: collected.baselineDiff } : {}),
    ...(ctx.basePr ? { basePr: ctx.basePr } : {}),
    ...(collected.reviewHold !== undefined ? { reviewHold: collected.reviewHold } : {}),
    ...(ctx.contractUnknown?.length ? { contractUnknown: ctx.contractUnknown } : {}),
    landedBefore: ctx.landedBefore,
    ...(ctx.cardSeat ? { cardSeat: ctx.cardSeat } : {}),
    ...(ctx.org ? { org: ctx.org } : {}),
  };
}

/** Run pure `decide` against worker-collected facts + tick-local state. */
export function reduceCollectedFacts(
  collected: CollectedPrFacts,
  ctx: Parameters<typeof toDecideFacts>[1],
  decideFn: (f: Facts) => Decision,
): Decision {
  return decideFn(toDecideFacts(collected, ctx));
}

/** Combine git-only worker results with current HQ facts; preserve legacy envelopes. */
export function collectFactsAtHq(
  worker: CollectedPrFacts,
  pr: PrInfo,
  d: Parameters<typeof gatherPrFactsLocal>[1],
  ctx: Parameters<typeof gatherPrFactsLocal>[2],
): CollectedPrFacts {
  if (!worker.git) return worker;
  return { ...gatherPrFactsLocal({ ...pr, files: worker.git.files }, d, ctx), git: worker.git };
}

/** Collect HQ per-PR facts for the decision. */
export function gatherPrFactsLocal(
  pr: PrInfo,
  d: Pick<
    LandDeps,
    'receipt' | 'olderReceiptHead' | 'focused' | 'baselineDiff' | 'security' | 'terra' | 'reviewHold' | 'securityReview'
  >,
  ctx: {
    readonly mainSha: string | null;
    readonly fp: string;
    readonly hold: string | null;
    readonly basePr: BasePrInfo | null;
    readonly now: Date;
    readonly reviewHoldOf: (pr: PrInfo, receipt: Pick<Receipt, 'dir'> | null) => ReviewAdmission | null;
    readonly host?: string;
    readonly jobKey?: string;
  },
): CollectedPrFacts {
  const receipt = d.receipt(pr.number, pr.head);
  const focused =
    receipt && receipt.focused.length && !(receipt.grade === 'L0' && receipt.focusedExit == null)
      ? d.focused(receipt)
      : null;
  const failing = !!focused && typeof focused === 'object' && ('swept' in focused ? focused.exit !== 0 : focused.fail > 0);
  const baselineDiff = failing && d.baselineDiff ? d.baselineDiff(pr.number, pr.head) : null;
  const terra = receipt && d.terra && security4Hits(pr.files).length ? d.terra(pr.number, pr.head) : undefined;
  const reviewHold = d.reviewHold ? ctx.reviewHoldOf(pr, receipt) : undefined;
  const secRev = d.securityReview ? d.securityReview(ctx.now) : undefined;
  return {
    schema: LAND_FACTS_SCHEMA,
    pr: pr.number,
    head: pr.head,
    mainSha: ctx.mainSha,
    fp: ctx.fp,
    ...(ctx.host ? { host: ctx.host } : {}),
    ...(ctx.jobKey ? { jobKey: ctx.jobKey } : {}),
    receipt,
    olderReceiptHead: receipt ? null : d.olderReceiptHead(pr.number, pr.head),
    focused,
    hold: ctx.hold,
    security: d.security(pr.number, pr.head),
    ...(terra !== undefined ? { terra } : {}),
    ...(secRev !== undefined ? { securityReview: secRev } : {}),
    ...(baselineDiff ? { baselineDiff } : {}),
    ...(ctx.basePr ? { basePr: ctx.basePr } : {}),
    ...(reviewHold !== undefined ? { reviewHold } : {}),
    collectedAt: ctx.now.toISOString(),
  };
}

export function validCollectedPrFacts(v: unknown, pr: number, head: string, fp: string): v is CollectedPrFacts {
  const f = v as CollectedPrFacts | null;
  return (
    !!f &&
    f.schema === LAND_FACTS_SCHEMA &&
    f.pr === pr &&
    f.head === head &&
    f.fp === fp &&
    Array.isArray(f.security)
  );
}

export function landFactsEnvelopePath(stateRoot: string, pr: number, head: string, fp: string): string {
  return join(stateRoot, 'land-graph', 'facts-envelopes', `${pr}-${head.slice(0, 12)}-${fp.slice(0, 12)}.json`);
}

export function writeLandFactsEnvelope(stateRoot: string, facts: CollectedPrFacts): string {
  const target = landFactsEnvelopePath(stateRoot, facts.pr, facts.head, facts.fp);
  mkdirSync(join(stateRoot, 'land-graph', 'facts-envelopes'), { recursive: true });
  const tmp = `${target}.${process.pid}.tmp`;
  try {
    writeFileSync(tmp, JSON.stringify(facts));
    renameSync(tmp, target);
  } finally {
    rmSync(tmp, { force: true });
  }
  return target;
}

const jobParams = (j: Job) => j.params as Readonly<Record<string, string | undefined>>;

function readFactsReceipt(
  j: Job,
  read: (path: string) => string | null,
): CollectedPrFacts | null {
  const p = jobParams(j);
  const pr = Number(p.pr);
  const head = p.head ?? '';
  const fp = p.fp ?? '';
  if (!j.result?.receiptPath) return null;
  const raw = read(j.result.receiptPath);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as unknown;
    return validCollectedPrFacts(parsed, pr, head, fp) ? parsed : null;
  } catch {
    return null;
  }
}

/** GATE-DESK adapter for LAND-DECIDE-FANOUT (`land-facts` jobs). */
export function factsDesk(
  store: DeskStore,
  kinds: JobKinds,
  opts: {
    readonly policy: LandDecidePolicy;
    readonly nowMs?: () => number;
    readonly read?: (path: string) => string | null;
  },
): FactsDesk {
  const nowMs = opts.nowMs ?? Date.now;
  const read = opts.read ?? ((p: string) => { try { return readFileSync(p, 'utf8'); } catch { return null; } });
  const kindId = opts.policy.jobKind || LAND_FACTS_KIND;
  const kind = kinds.kinds.get(kindId);
  if (!kind) throw new Error(`job kind ${kindId} is not declared in graphs/policies/job-kinds.yaml`);

  return {
    submit(req) {
      const params: Record<string, string> = {
        pr: String(req.pr.number),
        head: req.pr.head,
        fp: req.fp,
        main: req.mainSha ?? 'none',
        base: req.pr.base,
        ...(req.baseSha ? { base_sha: req.baseSha } : {}),
        p0: req.p0 ? '1' : '0',
        exclude_hq: req.policy.excludeHq ? '1' : '0',
        exclude_fleet: req.policy.excludeFleet ? '1' : '0',
        exclude_roles: req.policy.excludeRoles.join(','),
      };
      const maxAttemptsForPolicy = Math.min(kind.maxAttempts, 1 + Math.max(0, req.policy.failRetries));
      const existing = store.read(launchKey(kind, params));
      if (existing && existing.status === 'failed' && existing.attempt >= maxAttemptsForPolicy) {
        return { key: existing.key, reused: true, terminal: true, status: existing.status };
      }
      // If a failed job from an earlier attempt is still within retry budget, avoid its failing host and requeue cleanly.
      const avoid: Record<string, string> = existing?.status === 'failed' && existing.host
        ? { avoid_hosts: [...new Set([...(existing.params.avoid_hosts ?? '').split(',').filter(Boolean), existing.host])].join(',') }
        : {};
      const r = submit(store, kinds, { kind: kindId, by: LAND_FACTS_BY, params: { ...params, ...avoid } }, nowMs());
      // LAND-FACTS-OPEN-REFRESH: a new input fingerprint (main moved) supersedes this PR's older queued fact jobs — they can never
      // be the facts this tick reads (12-10 09:5x: 444 queued · 228 PRs · up to 5 stale fps per PR, none ever cancelled).
      for (const j of store.open()) {
        if (j.kind === kindId && j.by === LAND_FACTS_BY && j.status === 'queued' && j.key !== r.job.key && j.params.pr === params.pr) cancel(store, j.key, nowMs());
      }
      return {
        key: r.job.key,
        reused: r.reused,
        terminal: TERMINAL.has(r.job.status),
        status: r.job.status,
        ...(r.requeued ? { retryQueued: true } : {}),
      };
    },
    open() {
      // LAND-FACTS-OPEN-REFRESH (12-10 09:5x: #44925 widened the placement but the tick submits only keys it does not hold open —
      // 444 queued jobs kept exclude_roles hand,hq and the lane launched 0 with room 17): a still-queued job whose placement
      // exclusions differ from the policy is re-submitted (same dedupe key · the desk re-routes a queued job · no new job).
      const want: Record<string, string> = {
        exclude_hq: opts.policy.excludeHq ? '1' : '0',
        exclude_fleet: opts.policy.excludeFleet ? '1' : '0',
        exclude_roles: opts.policy.excludeRoles.join(','),
      };
      for (const j of store.open()) {
        if (j.kind !== kindId || j.by !== LAND_FACTS_BY || j.status !== 'queued') continue;
        if (Object.entries(want).some(([k, v]) => j.params[k] !== v)) submit(store, kinds, { kind: kindId, by: LAND_FACTS_BY, params: { ...j.params, ...want } }, nowMs());
      }
      return store
        .open()
        .filter((j) => j.kind === kindId && j.by === LAND_FACTS_BY && !TERMINAL.has(j.status))
        .map((j) => {
          const p = jobParams(j);
          return {
            key: j.key,
            pr: Number(p.pr),
            head: p.head ?? '',
            fp: p.fp ?? '',
            p0: p.p0 === '1',
          };
        });
    },
    collect() {
      return collect(store, LAND_FACTS_BY)
        .filter((j) => j.kind === kindId)
        .map((j) => {
          const p = jobParams(j);
          const rc = j.status === 'done' && typeof j.result?.rc === 'number' ? j.result.rc : null;
          const facts = j.status === 'done' && rc === 0 ? readFactsReceipt(j, read) : null;
          return {
            key: j.key,
            pr: Number(p.pr),
            head: p.head ?? '',
            fp: p.fp ?? '',
            p0: p.p0 === '1',
            status: j.status,
            attempt: j.attempt,
            rc,
            ...(j.host ? { host: j.host } : {}),
            ...(j.result?.why ? { why: j.result.why } : {}),
            facts,
          };
        });
    },
  };
}
