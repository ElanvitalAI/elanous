import type { WorkflowRunEvent } from '../../nexus/client';
import { automationMonthlyEstimate, automationSelectionFromCron } from './triggers/automations-picker';
import type { WorkflowDefinitionLike } from './workflow-graph-layout';

export type CostBillingSource = 'subscription' | 'api' | 'grant';

export interface CostShareEntry {
  readonly status?: string;
  readonly ok?: boolean;
  readonly durationMs?: number;
  readonly tokens?: number;
  readonly inputTokens?: number;
  readonly outputTokens?: number;
  readonly usd?: number;
  readonly paidUsd?: number;
  readonly subscriptionUsd?: number;
  readonly apiUsd?: number;
  readonly grantUsd?: number;
  readonly billing?: CostBillingSource | 'paid' | 'unknown';
  readonly grantId?: string;
}

export interface CostShareBreakdown {
  readonly subscriptionUsd: number;
  readonly apiUsd: number;
  readonly grantUsd: number;
  readonly totalUsd: number;
  readonly subscriptionShare: number;
  readonly apiShare: number;
  readonly grantShare: number;
  readonly seconds: number | null;
  readonly tokens: number | null;
}

const QUALIFYING_STATUSES = new Set([
  'done',
  'completed',
  'succeeded',
  'ok',
]);

/** Share of a part in a total; a measured total of 0 has no shares (0), never a divide by zero. */
function shareOf(part: number, total: number): number {
  return total > 0 ? round6(part / total) : 0;
}

/** Equal at badge precision, and — below it — equal up to floating-point addition error (never «0.000001 vs 0»). */
function sameAmount(a: number, b: number): boolean {
  if (Math.round(a * 1_000_000) !== Math.round(b * 1_000_000)) return false;
  return Math.abs(a - b) <= Number.EPSILON * Math.max(Math.abs(a), Math.abs(b)) * FLOAT_SUM_ULPS;
}
// Source: a three-part sum carries at most a few ulps of rounding error; 8 ulps keeps exact splits equal and any real gap unequal.
const FLOAT_SUM_ULPS = 8;

function round6(n: number): number {
  const rounded = Math.round(n * 1_000_000) / 1_000_000;
  // A measured positive cost below the badge precision is kept as measured — never shown as a free run.
  return n > 0 && rounded === 0 ? n : rounded;
}

function isFiniteNonNeg(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0;
}

const FAILED_STATUSES = new Set(['failed', 'error', 'errored']);

function isFailedEntry(entry: CostShareEntry): boolean {
  return entry.ok === false || (entry.status !== undefined && FAILED_STATUSES.has(entry.status));
}

function isCompletedEntry(entry: CostShareEntry): boolean {
  if (entry.ok === false) return false;
  if (entry.status !== undefined) return QUALIFYING_STATUSES.has(entry.status);
  return entry.ok === true;
}

function resolveEntryTokens(entry: CostShareEntry): number | null {
  if (isFiniteNonNeg(entry.tokens)) return entry.tokens;
  // Without an explicit total, both sides must be measured — a missing side is unknown, never 0.
  if (!isFiniteNonNeg(entry.inputTokens) || !isFiniteNonNeg(entry.outputTokens)) return null;
  return entry.inputTokens + entry.outputTokens;
}

function resolveEntryUsdSplit(
  entry: CostShareEntry,
): { subscriptionUsd: number; apiUsd: number; grantUsd: number } | null {
  const hasExplicit =
    entry.subscriptionUsd !== undefined ||
    entry.apiUsd !== undefined ||
    entry.grantUsd !== undefined;

  if (hasExplicit) {
    const hasTotal = entry.usd !== undefined;
    // A split must explain the whole cost: with no total, all three parts are required;
    // with a total, the parts must add up to it. Otherwise the line stays unknown.
    if (!hasTotal && (entry.subscriptionUsd === undefined || entry.apiUsd === undefined || entry.grantUsd === undefined)) return null;
    const sub = entry.subscriptionUsd ?? 0;
    const api = entry.apiUsd ?? 0;
    const grant = entry.grantUsd ?? 0;
    if (!isFiniteNonNeg(sub) || !isFiniteNonNeg(api) || !isFiniteNonNeg(grant)) return null;
    if (hasTotal && (!isFiniteNonNeg(entry.usd) || !sameAmount(sub + api + grant, entry.usd))) return null;
    return { subscriptionUsd: sub, apiUsd: api, grantUsd: grant };
  }

  if (!isFiniteNonNeg(entry.usd)) return null;
  // A paid overflow that is present but not a measured amount is unknown, not «no overflow» — checked before the free-run branch.
  if (entry.paidUsd !== undefined && !isFiniteNonNeg(entry.paidUsd)) return null;
  if (entry.billing === 'subscription' && entry.paidUsd !== undefined && entry.paidUsd > entry.usd) return null;
  if (entry.usd === 0) {
    return { subscriptionUsd: 0, apiUsd: 0, grantUsd: 0 };
  }

  if (entry.billing === 'grant' || (entry.grantId !== undefined && entry.grantId.length > 0)) {
    return { subscriptionUsd: 0, apiUsd: 0, grantUsd: entry.usd };
  }
  if (entry.billing === 'api' || entry.billing === 'paid') {
    return { subscriptionUsd: 0, apiUsd: entry.usd, grantUsd: 0 };
  }
  if (entry.billing === 'subscription') {
    if (isFiniteNonNeg(entry.paidUsd) && entry.paidUsd > 0) {
      return { subscriptionUsd: entry.usd - entry.paidUsd, apiUsd: entry.paidUsd, grantUsd: 0 };
    }
    return { subscriptionUsd: entry.usd, apiUsd: 0, grantUsd: 0 };
  }

  return null;
}

/**
 * Compute subscription / API / grant cost shares for qualifying run entries.
 * Returns null for inputs outside the completion condition (non-qualifying
 * status, missing/unknown billing, negative/non-finite cost, a split that does
 * not explain its total). A measured cost of 0 is kept as 0 (free run ≠ «—») so
 * callers outside the condition remain unchanged.
 */
export function calculateCostShares(
  entries: ReadonlyArray<CostShareEntry>,
): CostShareBreakdown | null {
  if (entries.length === 0) return null;

  let subscriptionUsd = 0;
  let apiUsd = 0;
  let grantUsd = 0;
  let totalDurationMs = 0;
  let allHaveDuration = true;
  let totalTokens = 0;
  let allHaveTokens = true;
  let qualifyingCount = 0;

  for (const entry of entries) {
    // A failed node spent cost the run cannot attribute: the run total is unknown, never understated (CANVAS-COST-BADGES-3).
    if (isFailedEntry(entry)) return null;
    if (!isCompletedEntry(entry)) continue;
    if (entry.billing === 'unknown') return null;
    const split = resolveEntryUsdSplit(entry);
    if (!split) return null;

    qualifyingCount++;
    subscriptionUsd += split.subscriptionUsd;
    apiUsd += split.apiUsd;
    grantUsd += split.grantUsd;

    if (isFiniteNonNeg(entry.durationMs)) {
      totalDurationMs += entry.durationMs;
    } else {
      allHaveDuration = false;
    }
    const tok = resolveEntryTokens(entry);
    if (tok !== null) {
      totalTokens += tok;
    } else {
      allHaveTokens = false;
    }
  }

  if (qualifyingCount === 0) return null;

  const sub = round6(subscriptionUsd);
  const api = round6(apiUsd);
  const grant = round6(grantUsd);
  const totalUsd = round6(sub + api + grant);

  return {
    subscriptionUsd: sub,
    apiUsd: api,
    grantUsd: grant,
    totalUsd,
    subscriptionShare: shareOf(sub, totalUsd),
    apiShare: shareOf(api, totalUsd),
    grantShare: shareOf(grant, totalUsd),
    seconds: allHaveDuration ? round6(totalDurationMs / 1000) : null,
    tokens: allHaveTokens ? totalTokens : null,
  };
}

/**
 * Extract qualifying cost-share entries from workflow run events (optionally
 * filtered to a single nodeId). Events without cost/billing attribution
 * yield null so non-qualifying runs stay unchanged.
 */
export function calculateRunEventCostShares(
  events: ReadonlyArray<WorkflowRunEvent>,
  nodeId?: string,
): CostShareBreakdown | null {
  const entries: CostShareEntry[] = [];
  for (const ev of events) {
    if (ev.type !== 'node_done' || !ev.result) continue;
    if (nodeId !== undefined && ev.nodeId !== nodeId) continue;
    const raw = ev.result as CostShareEntry & {
      cost?: CostShareEntry;
      usage?: CostShareEntry;
    };
    // Each field from `cost`, then `usage`, then the result itself — a run may report tokens in usage and dollars in cost.
    const sources = [raw.cost, raw.usage, raw].filter((src): src is CostShareEntry => !!src && typeof src === 'object');
    const pick = <K extends keyof CostShareEntry>(key: K): CostShareEntry[K] => sources.find((src) => src[key] !== undefined)?.[key];
    entries.push({
      ok: sources.some((src) => src.ok === false) ? false : ev.result.ok,
      durationMs: ev.result.durationMs,
      tokens: pick('tokens'),
      inputTokens: pick('inputTokens'),
      outputTokens: pick('outputTokens'),
      usd: pick('usd'),
      paidUsd: pick('paidUsd'),
      subscriptionUsd: pick('subscriptionUsd'),
      apiUsd: pick('apiUsd'),
      grantUsd: pick('grantUsd'),
      billing: sources.some((src) => src.billing === 'unknown') ? 'unknown' : pick('billing'),
      grantId: pick('grantId'),
    });
  }
  return calculateCostShares(entries);
}

// Source: Gregorian mean month = (365.2425 / 12) days * 86,400,000 ms/day — aligns with automations-picker.ts.
const MEAN_MONTH_DAYS = 365.2425 / 12;
const MEAN_MONTH_MS = MEAN_MONTH_DAYS * 86_400_000;
const DAYS_PER_WEEK = 7;

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

function runsPerMonthForCron(cron: string): number | null {
  const selection = automationSelectionFromCron(cron);
  if (selection) return automationMonthlyEstimate(selection)?.runsPerMonth ?? null;

  const text = cron.trim();
  if (/^0 \*\/1 \* \* \*$/.test(text)) return round1(MEAN_MONTH_DAYS * 24);

  const daily = /^(\d{1,2}) (\d{1,2}) \* \* \*$/.exec(text);
  if (daily && Number(daily[1]) < 60 && Number(daily[2]) < 24) {
    return round1(MEAN_MONTH_DAYS);
  }

  const dayRange = /^(\d{1,2}) (\d{1,2}) \* \* ([0-6])-([0-6])$/.exec(text);
  if (dayRange && Number(dayRange[1]) < 60 && Number(dayRange[2]) < 24) {
    const start = Number(dayRange[3]);
    const end = Number(dayRange[4]);
    if (start <= end) return round1(((end - start + 1) * MEAN_MONTH_DAYS) / DAYS_PER_WEEK);
  }

  const monthly = /^(\d{1,2}) (\d{1,2}) (\d{1,2}) \* \*$/.exec(text);
  if (monthly && Number(monthly[1]) < 60 && Number(monthly[2]) < 24) {
    const dom = Number(monthly[3]);
    if (dom >= 1 && dom <= 31) return 1;
  }

  return null;
}

/** True when the workflow has at least one enabled schedule trigger (an Automation) — its card shows even when the
 *  monthly count is unknown (then «—»), never hidden. */
export function workflowHasEnabledSchedule(definition: WorkflowDefinitionLike | null | undefined): boolean {
  return !!definition && Array.isArray(definition.nodes) && definition.nodes.some((node) => {
    const raw = node['scheduleTrigger'];
    return typeof raw === 'object' && raw !== null && !Array.isArray(raw) && (raw as { enabled?: unknown }).enabled !== false;
  });
}

/**
 * Derive expected monthly run count from a workflow definition's enabled schedule triggers.
 * Returns null when the workflow has no enabled schedule cadence.
 */
export function resolveWorkflowAutomationRunsPerMonth(
  definition: WorkflowDefinitionLike | null | undefined,
): number | null {
  if (!definition || !Array.isArray(definition.nodes)) return null;
  let total = 0;
  let matched = false;
  for (const node of definition.nodes) {
    const raw = node['scheduleTrigger'];
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) continue;
    const sched = raw as { type?: unknown; cron?: unknown; interval?: unknown; enabled?: unknown };
    if (sched.enabled === false) continue;
    if (sched.type === 'cron' && typeof sched.cron === 'string') {
      const runs = runsPerMonthForCron(sched.cron);
      if (runs === null || runs <= 0) return null;
      total += runs;
      matched = true;
    } else if (sched.type === 'interval' && typeof sched.interval === 'number' && Number.isFinite(sched.interval) && sched.interval > 0) {
      total += Math.round((MEAN_MONTH_MS / sched.interval) * 10) / 10;
      matched = true;
    } else {
      return null;
    }
  }
  return matched && total > 0 ? Math.round(total * 10) / 10 : null;
}

/**
 * Scale a qualifying per-run breakdown to an Automation monthly estimate.
 * Returns null if the per-run breakdown is null or runsPerMonth is not positive.
 */
export function estimateAutomationMonthlyCost(
  runsPerMonth: number,
  perRun: CostShareBreakdown | null,
): CostShareBreakdown | null {
  if (!perRun || !Number.isFinite(runsPerMonth) || runsPerMonth <= 0) return null;
  const sub = round6(perRun.subscriptionUsd * runsPerMonth);
  const api = round6(perRun.apiUsd * runsPerMonth);
  const grant = round6(perRun.grantUsd * runsPerMonth);
  const totalUsd = round6(sub + api + grant);

  return {
    subscriptionUsd: sub,
    apiUsd: api,
    grantUsd: grant,
    totalUsd,
    subscriptionShare: perRun.subscriptionShare,
    apiShare: perRun.apiShare,
    grantShare: perRun.grantShare,
    seconds: perRun.seconds !== null ? round6(perRun.seconds * runsPerMonth) : null,
    tokens: perRun.tokens !== null ? Math.round(perRun.tokens * runsPerMonth) : null,
  };
}
