// SEARCH-PROVIDER-TOPIC-BENCH-ROUTING ③ — 5-provider x 6-topic quantitative benchmark harness
// and benchmark-driven routing policy updater.
//
// Evaluates Firecrawl (incl. Firecrawl Dev Index on dev-docs), Tavily, Exa, Brave, and ddg-free
// across 6 topics (market-outlook / current-affairs / corporate-ir / dev-docs / korean-local / academic)
// on 6 quantitative dimensions: relevance, recency, citation validity, Korean quality, latency, and cost.
// Availability probing always runs FIRST; unavailable providers are never called.
// Empty or all-failed benchmark reports fail closed and never mutate the routing config.
import { debug } from '../debug/log.js';
import type { WebSearchHit, WebSearchProvider } from './provider.js';
import {
  DEFAULT_SEARCH_ROUTING_POLICY,
  SEARCH_BENCHMARK_TOPICS,
  SEARCH_TOPICS,
  enforceLastFallbackOrder,
  probeSearchProviderAvailability,
  type SearchBenchmarkTopic,
  type SearchProviderAvailability,
  type SearchProviderUnavailableReason,
  type SearchRouteProviderId,
  type SearchRoutingPolicy,
  type SearchTopic,
} from './routing.js';

export const SEARCH_BENCHMARK_CATEGORY = 'search.benchmark';
export const SEARCH_BENCHMARK_PROVIDERS = [
  'firecrawl',
  'tavily',
  'exa',
  'brave',
  'ddg-free',
] as const;

export const SEARCH_BENCHMARK_DEV_PROVIDER: SearchRouteProviderId = 'firecrawl-dev';

export interface SearchBenchmarkCase {
  id: string;
  /** Canonical 6 benchmark topics (`market-outlook`..`academic`); unknown topics are deferred independently. */
  topic: string;
  query: string;
  expectedTerms: readonly string[];
  koreanExpected?: boolean;
  limit?: number;
}

export interface SearchBenchmarkCellMetrics {
  relevance: number;
  recency: number;
  citationValidity: number;
  koreanQuality: number;
  latencyMs: number;
  latencyScore: number;
  costUsd: number;
  costScore: number;
  compositeScore: number;
}

export interface SearchBenchmarkCellResult {
  provider: string;
  topic: SearchBenchmarkTopic;
  status: 'ok' | 'unavailable' | 'failed' | 'empty';
  sampleCount: number;
  okCount: number;
  failureCount: number;
  unavailableReason?: SearchProviderUnavailableReason;
  errorCode?: string;
  metrics: SearchBenchmarkCellMetrics;
}

export interface SearchBenchmarkReport {
  probedAt: string;
  availability: SearchProviderAvailability[];
  providers: SearchRouteProviderId[];
  topics: SearchBenchmarkTopic[];
  deferredProviders: string[];
  deferredTopics: string[];
  totalCases: number;
  cells: SearchBenchmarkCellResult[];
}

export interface SearchBenchmarkDeps {
  providers: readonly WebSearchProvider[];
  /** Explicit provider ids to benchmark; defaults to the 5 core providers (+ firecrawl-dev if registered). */
  providerIds?: readonly string[];
  isEnabled?: (providerId: string) => boolean | undefined;
  policy?: SearchRoutingPolicy;
  /** Optional deterministic citation verifier (true = valid live citation URL). Defaults to structural https check. */
  verifyCitation?: (url: string, hit: WebSearchHit) => boolean | Promise<boolean>;
  now?: () => number;
  signal?: AbortSignal;
  probeTimeoutMs?: number;
}

export interface SearchRoutingTopicDiff {
  topic: SearchTopic;
  before: readonly SearchRouteProviderId[];
  after: readonly SearchRouteProviderId[];
  changed: boolean;
  leader: SearchRouteProviderId;
  leaderScore: number | null;
}

export interface SearchRoutingPolicyUpdate {
  updated: boolean;
  reason?: 'empty-benchmark';
  policy: SearchRoutingPolicy;
  diffs: SearchRoutingTopicDiff[];
  skippedTopics: SearchTopic[];
}

const CORE_BENCHMARK_PROVIDER_SET = new Set<string>([
  ...SEARCH_BENCHMARK_PROVIDERS,
  SEARCH_BENCHMARK_DEV_PROVIDER,
]);

const CORE_BENCHMARK_TOPIC_SET = new Set<string>(SEARCH_BENCHMARK_TOPICS);

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1, value));
}

function round4(value: number): number {
  return Math.round(value * 10_000) / 10_000;
}

function hasHangul(text: string): boolean {
  return /[\uAC00-\uD7A3]/.test(text);
}

function isValidPublicCitationUrl(raw: string): boolean {
  try {
    const url = new URL(raw);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return false;
    const host = url.hostname.toLowerCase();
    if (!host || host === 'localhost' || host === '127.0.0.1' || host === '[::1]') return false;
    return host.includes('.');
  } catch {
    return false;
  }
}

function scoreRelevance(hits: readonly WebSearchHit[], expectedTerms: readonly string[]): number {
  if (hits.length === 0) return 0;
  if (expectedTerms.length === 0) {
    const scored = hits.map(hit => (typeof hit.score === 'number' ? clamp01(hit.score) : 0.5));
    return scored.reduce((sum, value) => sum + value, 0) / scored.length;
  }
  const loweredTerms = expectedTerms.map(term => term.trim().toLowerCase()).filter(Boolean);
  if (loweredTerms.length === 0) return 0.5;
  const corpus = hits.map(hit => `${hit.title} ${hit.snippet} ${hit.url}`.toLowerCase()).join(' ');
  const termCoverage = loweredTerms.filter(term => corpus.includes(term)).length / loweredTerms.length;
  const hitMatchRate = hits.filter(hit => {
    const text = `${hit.title} ${hit.snippet}`.toLowerCase();
    return loweredTerms.some(term => text.includes(term));
  }).length / hits.length;
  return clamp01((termCoverage * 0.65) + (hitMatchRate * 0.35));
}

function scoreRecency(hits: readonly WebSearchHit[], nowMs: number, windowDays: number): number {
  if (hits.length === 0) return 0;
  const windowMs = Math.max(1, windowDays) * 86_400_000;
  let sum = 0;
  for (const hit of hits) {
    if (typeof hit.publishedAt !== 'number' || !Number.isFinite(hit.publishedAt)) {
      sum += 0.25;
      continue;
    }
    const ageMs = Math.max(0, nowMs - hit.publishedAt);
    sum += clamp01(1 - (ageMs / (windowMs * 2)));
  }
  return clamp01(sum / hits.length);
}

async function scoreCitations(
  hits: readonly WebSearchHit[],
  verifyCitation?: (url: string, hit: WebSearchHit) => boolean | Promise<boolean>,
): Promise<number> {
  if (hits.length === 0) return 0;
  let valid = 0;
  for (const hit of hits) {
    if (!isValidPublicCitationUrl(hit.url)) continue;
    const ok = verifyCitation ? await verifyCitation(hit.url, hit) : true;
    if (ok) valid += 1;
  }
  return clamp01(valid / hits.length);
}

function scoreKoreanQuality(hits: readonly WebSearchHit[], query: string, koreanExpected?: boolean): number {
  if (hits.length === 0) return 0;
  const expectsKorean = koreanExpected ?? hasHangul(query);
  if (!expectsKorean) {
    const clean = hits.filter(hit => hit.title.trim().length > 0 && hit.snippet.trim().length > 0).length;
    return clamp01(clean / hits.length);
  }
  const hangulHits = hits.filter(hit => hasHangul(`${hit.title} ${hit.snippet}`)).length;
  return clamp01(hangulHits / hits.length);
}

function computeComposite(
  metrics: Omit<SearchBenchmarkCellMetrics, 'compositeScore'>,
  policy: SearchRoutingPolicy,
): number {
  const w = policy.benchmark.weights;
  const totalWeight = w.relevance + w.recency + w.citationValidity + w.koreanQuality + w.latency + w.cost;
  const raw = (metrics.relevance * w.relevance)
    + (metrics.recency * w.recency)
    + (metrics.citationValidity * w.citationValidity)
    + (metrics.koreanQuality * w.koreanQuality)
    + (metrics.latencyScore * w.latency)
    + (metrics.costScore * w.cost);
  return round4(clamp01(raw / totalWeight));
}

function zeroMetrics(costUsd: number, maxUnitCostUsd: number): SearchBenchmarkCellMetrics {
  const costScore = round4(clamp01(1 - (costUsd / Math.max(0.0001, maxUnitCostUsd))));
  return {
    relevance: 0,
    recency: 0,
    citationValidity: 0,
    koreanQuality: 0,
    latencyMs: 0,
    latencyScore: 0,
    costUsd,
    costScore,
    compositeScore: 0,
  };
}

function errorCodeOf(error: unknown): string {
  if (error instanceof Error) {
    if (error.name === 'AbortError' || error.name === 'TimeoutError') return error.name;
    return 'provider-call-failed';
  }
  return 'provider-call-failed';
}

/** Run the 5-provider x 6-topic benchmark in an isolated or live runtime.
 *  Probes service availability FIRST, skips unavailable providers without calling them,
 *  defers extra providers/topics independently, and emits structured execution records. */
export async function runSearchProviderBenchmark(
  cases: readonly SearchBenchmarkCase[],
  deps: SearchBenchmarkDeps,
): Promise<SearchBenchmarkReport> {
  const policy = deps.policy ?? DEFAULT_SEARCH_ROUTING_POLICY;
  const now = deps.now ?? Date.now;
  const requestedProviders = deps.providerIds
    ? [...new Set(deps.providerIds)]
    : [
      ...SEARCH_BENCHMARK_PROVIDERS,
      ...(deps.providers.some(provider => provider.id === SEARCH_BENCHMARK_DEV_PROVIDER)
        ? [SEARCH_BENCHMARK_DEV_PROVIDER] : []),
    ];

  const coreProviders: SearchRouteProviderId[] = [];
  const deferredProviders: string[] = [];
  for (const id of requestedProviders) {
    if (CORE_BENCHMARK_PROVIDER_SET.has(id)) coreProviders.push(id as SearchRouteProviderId);
    else deferredProviders.push(id);
  }

  // Step 1: Probe environment service availability FIRST (before any provider search call).
  const probedAt = new Date(now()).toISOString();
  const availability = await probeSearchProviderAvailability(coreProviders, {
    registered: deps.providers,
    isEnabled: deps.isEnabled,
    signal: deps.signal,
    timeoutMs: deps.probeTimeoutMs,
  });
  debug.log(SEARCH_BENCHMARK_CATEGORY, 'availability-probed', {
    probedAt,
    providers: availability.map(entry => ({
      provider: entry.provider,
      available: entry.available,
      ...(entry.reason ? { reason: entry.reason } : {}),
    })),
    deferredProviders,
  });

  const coreCasesByTopic = new Map<SearchBenchmarkTopic, SearchBenchmarkCase[]>();
  const deferredTopicsSet = new Set<string>();
  for (const benchCase of cases) {
    if (CORE_BENCHMARK_TOPIC_SET.has(benchCase.topic)) {
      const topic = benchCase.topic as SearchBenchmarkTopic;
      const bucket = coreCasesByTopic.get(topic) ?? [];
      bucket.push(benchCase);
      coreCasesByTopic.set(topic, bucket);
    } else {
      deferredTopicsSet.add(benchCase.topic);
    }
  }
  const deferredTopics = [...deferredTopicsSet];
  const measuredTopics = SEARCH_BENCHMARK_TOPICS.filter(topic => (coreCasesByTopic.get(topic)?.length ?? 0) > 0);
  const availabilityById = new Map(availability.map(entry => [entry.provider, entry]));
  const adapterById = new Map(deps.providers.map(provider => [provider.id, provider]));
  const cells: SearchBenchmarkCellResult[] = [];

  for (const topic of measuredTopics) {
    const topicCases = coreCasesByTopic.get(topic) ?? [];
    const windowDays = policy.benchmark.freshnessWindowDays[topic];
    for (const providerId of coreProviders) {
      if (providerId === SEARCH_BENCHMARK_DEV_PROVIDER && topic !== 'dev-docs') continue;
      const costUsd = policy.benchmark.providerUnitCostUsd[providerId];
      const probe = availabilityById.get(providerId);
      const adapter = adapterById.get(providerId);
      if (!probe?.available || !adapter) {
        cells.push({
          provider: providerId,
          topic,
          status: 'unavailable',
          sampleCount: topicCases.length,
          okCount: 0,
          failureCount: 0,
          unavailableReason: probe?.reason ?? 'no-adapter',
          metrics: zeroMetrics(costUsd, policy.benchmark.maxUnitCostUsd),
        });
        continue;
      }

      let okCount = 0;
      let failureCount = 0;
      let lastErrorCode: string | undefined;
      let sumRelevance = 0;
      let sumRecency = 0;
      let sumCitation = 0;
      let sumKorean = 0;
      let sumLatencyMs = 0;

      for (const benchCase of topicCases) {
        const startedAt = now();
        try {
          const result = await adapter.search(
            { query: benchCase.query, limit: benchCase.limit ?? 5 },
            deps.signal,
          );
          const measuredMs = Math.max(0, result.durationMs > 0 ? result.durationMs : now() - startedAt);
          const hits = result.hits;
          if (hits.length === 0) {
            sumLatencyMs += measuredMs;
            continue;
          }
          okCount += 1;
          sumRelevance += scoreRelevance(hits, benchCase.expectedTerms);
          sumRecency += scoreRecency(hits, now(), windowDays);
          sumCitation += await scoreCitations(hits, deps.verifyCitation);
          sumKorean += scoreKoreanQuality(hits, benchCase.query, benchCase.koreanExpected);
          sumLatencyMs += measuredMs;
        } catch (error) {
          failureCount += 1;
          lastErrorCode = errorCodeOf(error);
          debug.log(SEARCH_BENCHMARK_CATEGORY, 'provider-call-failed', {
            provider: providerId,
            topic,
            caseId: benchCase.id,
            errorCode: lastErrorCode,
          }, { level: 'warn' });
        }
      }

      if (okCount === 0) {
        cells.push({
          provider: providerId,
          topic,
          status: failureCount > 0 ? 'failed' : 'empty',
          sampleCount: topicCases.length,
          okCount: 0,
          failureCount,
          ...(lastErrorCode ? { errorCode: lastErrorCode } : {}),
          metrics: zeroMetrics(costUsd, policy.benchmark.maxUnitCostUsd),
        });
        continue;
      }

      const avgRelevance = round4(sumRelevance / okCount);
      const avgRecency = round4(sumRecency / okCount);
      const avgCitation = round4(sumCitation / okCount);
      const avgKorean = round4(sumKorean / okCount);
      const avgLatencyMs = round4(sumLatencyMs / okCount);
      const latencyScore = round4(clamp01(1 - (avgLatencyMs / policy.benchmark.latencyBudgetMs)));
      const costScore = round4(clamp01(1 - (costUsd / policy.benchmark.maxUnitCostUsd)));
      const reliabilityFactor = okCount / Math.max(1, topicCases.length);
      const rawComposite = computeComposite({
        relevance: avgRelevance,
        recency: avgRecency,
        citationValidity: avgCitation,
        koreanQuality: avgKorean,
        latencyMs: avgLatencyMs,
        latencyScore,
        costUsd,
        costScore,
      }, policy);
      const compositeScore = round4(clamp01(rawComposite * reliabilityFactor));

      cells.push({
        provider: providerId,
        topic,
        status: 'ok',
        sampleCount: topicCases.length,
        okCount,
        failureCount,
        metrics: {
          relevance: avgRelevance,
          recency: avgRecency,
          citationValidity: avgCitation,
          koreanQuality: avgKorean,
          latencyMs: avgLatencyMs,
          latencyScore,
          costUsd,
          costScore,
          compositeScore,
        },
      });
    }
  }

  const report: SearchBenchmarkReport = {
    probedAt,
    availability,
    providers: coreProviders,
    topics: measuredTopics,
    deferredProviders,
    deferredTopics,
    totalCases: cases.length,
    cells,
  };

  debug.log(SEARCH_BENCHMARK_CATEGORY, 'completed', {
    probedAt,
    totalCases: cases.length,
    providerCount: coreProviders.length,
    topicCount: measuredTopics.length,
    okCells: cells.filter(cell => cell.status === 'ok').length,
    unavailableCells: cells.filter(cell => cell.status === 'unavailable').length,
    failedCells: cells.filter(cell => cell.status === 'failed').length,
    deferredProviders,
    deferredTopics,
  });

  return report;
}

function rankProvidersForTopic(
  baseRoute: readonly SearchRouteProviderId[],
  scores: ReadonlyMap<SearchRouteProviderId, number>,
  lastFallback: SearchRouteProviderId,
): readonly SearchRouteProviderId[] {
  const candidates = [...new Set([...baseRoute, ...scores.keys()])];
  const baseIndex = new Map(baseRoute.map((id, idx) => [id, idx]));
  const nonFallback = candidates.filter(id => id !== lastFallback);
  nonFallback.sort((a, b) => {
    const scoreA = scores.get(a);
    const scoreB = scores.get(b);
    if (scoreA !== undefined && scoreB !== undefined && scoreA !== scoreB) return scoreB - scoreA;
    if (scoreA !== undefined && scoreB === undefined) return -1;
    if (scoreA === undefined && scoreB !== undefined) return 1;
    return (baseIndex.get(a) ?? Number.MAX_SAFE_INTEGER) - (baseIndex.get(b) ?? Number.MAX_SAFE_INTEGER);
  });
  return enforceLastFallbackOrder(
    candidates.includes(lastFallback) ? [...nonFallback, lastFallback] : nonFallback,
    lastFallback,
  );
}

function aggregateScores(
  cells: readonly SearchBenchmarkCellResult[],
  topics: readonly SearchBenchmarkTopic[],
): Map<SearchRouteProviderId, number> {
  const sums = new Map<SearchRouteProviderId, { total: number; count: number }>();
  for (const cell of cells) {
    if (cell.status !== 'ok' || !topics.includes(cell.topic)) continue;
    const id = cell.provider as SearchRouteProviderId;
    const current = sums.get(id) ?? { total: 0, count: 0 };
    current.total += cell.metrics.compositeScore;
    current.count += 1;
    sums.set(id, current);
  }
  const avg = new Map<SearchRouteProviderId, number>();
  for (const [id, entry] of sums.entries()) avg.set(id, round4(entry.total / entry.count));
  return avg;
}

/** Update a routing policy from a completed benchmark report.
 *  Empty or zero-ok reports fail closed: the base routing policy is returned untouched and logged. */
export function deriveRoutingPolicyFromBenchmark(
  basePolicy: SearchRoutingPolicy,
  report: SearchBenchmarkReport,
  updatedAt = report.probedAt,
): SearchRoutingPolicyUpdate {
  const okCells = report.cells.filter(cell => cell.status === 'ok');
  if (report.cells.length === 0 || okCells.length === 0) {
    debug.log(SEARCH_BENCHMARK_CATEGORY, 'routing-update-skipped', {
      reason: 'empty-benchmark',
      totalCells: report.cells.length,
      okCells: okCells.length,
    }, { level: 'warn' });
    return {
      updated: false,
      reason: 'empty-benchmark',
      policy: basePolicy,
      diffs: [],
      skippedTopics: [...SEARCH_TOPICS],
    };
  }

  const nextRoutes = {} as Record<SearchTopic, readonly SearchRouteProviderId[]>;
  const diffs: SearchRoutingTopicDiff[] = [];
  const skippedTopics: SearchTopic[] = [];
  const lastFallback = basePolicy.omniCrawlRoles.lastFallback;

  const topicSourceMap: Record<SearchTopic, readonly SearchBenchmarkTopic[]> = {
    default: ['corporate-ir', 'market-outlook', 'korean-local'],
    'web-news': ['current-affairs', 'market-outlook'],
    'dev-docs': ['dev-docs'],
    semantic: ['academic'],
    'market-outlook': ['market-outlook'],
    'current-affairs': ['current-affairs'],
    'corporate-ir': ['corporate-ir'],
    'korean-local': ['korean-local'],
    academic: ['academic'],
  };

  for (const topic of SEARCH_TOPICS) {
    const before = basePolicy.routes[topic];
    const scores = aggregateScores(okCells, topicSourceMap[topic]);
    if (scores.size === 0) {
      nextRoutes[topic] = before;
      skippedTopics.push(topic);
      continue;
    }
    const after = rankProvidersForTopic(before, scores, lastFallback);
    nextRoutes[topic] = after;
    const leader = after[0]!;
    diffs.push({
      topic,
      before,
      after,
      changed: before.join(',') !== after.join(','),
      leader,
      leaderScore: scores.get(leader) ?? null,
    });
  }

  const updatedPolicy: SearchRoutingPolicy = Object.freeze({
    ...basePolicy,
    routes: Object.freeze(nextRoutes),
    benchmarkMeta: Object.freeze({
      source: 'benchmark',
      updatedAt,
    }),
  });

  debug.log(SEARCH_BENCHMARK_CATEGORY, 'routing-updated', {
    updated: true,
    updatedAt,
    updatedTopics: diffs.map(diff => diff.topic),
    changedTopics: diffs.filter(diff => diff.changed).map(diff => ({
      topic: diff.topic,
      before: [...diff.before],
      after: [...diff.after],
      leader: diff.leader,
      leaderScore: diff.leaderScore,
    })),
    skippedTopics,
    omniCrawlRoles: { ...basePolicy.omniCrawlRoles },
  });

  return {
    updated: true,
    policy: updatedPolicy,
    diffs,
    skippedTopics,
  };
}

/** Canonical 6-topic benchmark suite used by `eln research --benchmark` when no custom JSON fixture is supplied. */
export const DEFAULT_SEARCH_BENCHMARK_CASES: readonly SearchBenchmarkCase[] = Object.freeze([
  {
    id: 'market-outlook-hbm',
    topic: 'market-outlook',
    query: '2026 HBM4 memory semiconductor market outlook',
    expectedTerms: ['hbm', 'semiconductor', 'market', 'outlook', '2026'],
  },
  {
    id: 'current-affairs-bok-rate',
    topic: 'current-affairs',
    query: '한국은행 기준금리 결정 발표',
    expectedTerms: ['한국은행', '기준금리', '금리', '발표'],
    koreanExpected: true,
  },
  {
    id: 'corporate-ir-samsung',
    topic: 'corporate-ir',
    query: 'Samsung Electronics quarterly earnings IR filing',
    expectedTerms: ['samsung', 'earnings', 'quarterly', 'ir'],
  },
  {
    id: 'dev-docs-typescript-sdk',
    topic: 'dev-docs',
    query: 'Firecrawl API TypeScript SDK search documentation',
    expectedTerms: ['firecrawl', 'api', 'typescript', 'sdk', 'search'],
  },
  {
    id: 'korean-local-seoul-transit',
    topic: 'korean-local',
    query: '서울 심야버스 노선 시간표 안내',
    expectedTerms: ['서울', '심야버스', '노선', '안내'],
    koreanExpected: true,
  },
  {
    id: 'academic-rag-benchmark',
    topic: 'academic',
    query: 'retrieval augmented generation benchmark arxiv paper',
    expectedTerms: ['retrieval', 'generation', 'benchmark', 'arxiv'],
  },
]);
