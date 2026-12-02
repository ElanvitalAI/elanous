// SEARCH-PROVIDER-TOPIC-BENCH-ROUTING — availability probe, YAML topic routing SSOT, and benchmark update seam.
//
// Search provider order is never hardcoded at call sites. Routes live in `graphs/policies/search-provider-routing.yaml`
// inheriting omni-crawl's role routing (Firecrawl default, Tavily web/news, Firecrawl Dev Index dev docs, Exa semantic,
// Brave backup, ddg-free last-resort fallback), and are updated from measured 5-provider x 6-topic benchmarks.
// Availability is decided from structured config/credential PRESENCE only — never from a credential value.
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import {
  runSearchWithDeadline, SEARCH_DEADLINE_CODE, SEARCH_REQUEST_TIMEOUT_MS,
} from '../graph-runner/capability-providers/search-web-deadline.js';
import { debug } from '../debug/log.js';
import type { WebSearchProvider } from './provider.js';

export const SEARCH_BENCHMARK_TOPICS = [
  'market-outlook',
  'current-affairs',
  'corporate-ir',
  'dev-docs',
  'korean-local',
  'academic',
] as const;

export type SearchBenchmarkTopic = (typeof SEARCH_BENCHMARK_TOPICS)[number];

export const SEARCH_TOPICS = [
  'default',
  'web-news',
  'dev-docs',
  'semantic',
  'market-outlook',
  'current-affairs',
  'corporate-ir',
  'korean-local',
  'academic',
] as const;

export type SearchTopic = (typeof SEARCH_TOPICS)[number];

export const SEARCH_ROUTE_PROVIDERS = [
  'firecrawl',
  'firecrawl-dev',
  'tavily',
  'exa',
  'brave',
  'ddg-free',
] as const;

export type SearchRouteProviderId = (typeof SEARCH_ROUTE_PROVIDERS)[number];

/** `shadow` (default) computes and records the routed choice but keeps the legacy provider order; `on` uses the route. */
export type SearchRoutingMode = 'shadow' | 'on';

export type SearchRouteTable = Readonly<Record<SearchTopic, readonly SearchRouteProviderId[]>>;

export interface OmniCrawlRoleMap {
  default: SearchRouteProviderId;
  webNews: SearchRouteProviderId;
  devDocs: SearchRouteProviderId;
  semantic: SearchRouteProviderId;
  backup: SearchRouteProviderId;
  lastFallback: SearchRouteProviderId;
}

export interface SearchBenchmarkWeights {
  relevance: number;
  recency: number;
  citationValidity: number;
  koreanQuality: number;
  latency: number;
  cost: number;
}

export interface SearchBenchmarkPolicyConfig {
  weights: SearchBenchmarkWeights;
  latencyBudgetMs: number;
  maxUnitCostUsd: number;
  freshnessWindowDays: Readonly<Record<SearchTopic, number>>;
  providerUnitCostUsd: Readonly<Record<SearchRouteProviderId, number>>;
  topics: Readonly<Record<SearchBenchmarkTopic, string>>;
}

export interface SearchRoutingPolicy {
  version: number;
  omniCrawlRoles: OmniCrawlRoleMap;
  benchmark: SearchBenchmarkPolicyConfig;
  routes: SearchRouteTable;
  benchmarkMeta: {
    source: string;
    updatedAt: string | null;
  };
}

export const SEARCH_PROVIDER_ROUTING_POLICY_PATH = fileURLToPath(
  new URL('../../graphs/policies/search-provider-routing.yaml', import.meta.url),
);

export function isSearchTopic(value: unknown): value is SearchTopic {
  return typeof value === 'string' && (SEARCH_TOPICS as readonly string[]).includes(value);
}

export function isSearchRouteProviderId(value: unknown): value is SearchRouteProviderId {
  return typeof value === 'string' && (SEARCH_ROUTE_PROVIDERS as readonly string[]).includes(value);
}

function asRecord(value: unknown, field: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`search-provider-routing policy: ${field} must be a mapping`);
  }
  return value as Record<string, unknown>;
}

function asPositiveNumber(value: unknown, field: string, allowZero = false): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || (allowZero ? value < 0 : value <= 0)) {
    throw new Error(`search-provider-routing policy: ${field} must be a finite ${allowZero ? 'non-negative' : 'positive'} number`);
  }
  return value;
}

function asProviderId(value: unknown, field: string): SearchRouteProviderId {
  if (!isSearchRouteProviderId(value)) {
    throw new Error(`search-provider-routing policy: ${field} must be a known search provider id`);
  }
  return value;
}

/** Enforce omni-crawl's last-resort fallback invariant: `ddg-free` stays at the tail of every route when present. */
export function enforceLastFallbackOrder(
  ids: readonly SearchRouteProviderId[],
  lastFallback: SearchRouteProviderId = 'ddg-free',
): readonly SearchRouteProviderId[] {
  const unique: SearchRouteProviderId[] = [];
  let hasFallback = false;
  for (const id of ids) {
    if (id === lastFallback) {
      hasFallback = true;
      continue;
    }
    if (!unique.includes(id)) unique.push(id);
  }
  if (hasFallback) unique.push(lastFallback);
  return Object.freeze(unique);
}

export function parseSearchRoutingPolicyYaml(rawText: string): SearchRoutingPolicy {
  const doc = asRecord(parseYaml(rawText), 'root');
  if (doc.version !== 1) throw new Error('search-provider-routing policy: version must be 1');

  const rawRoles = asRecord(doc.omni_crawl_roles, 'omni_crawl_roles');
  const omniCrawlRoles: OmniCrawlRoleMap = Object.freeze({
    default: asProviderId(rawRoles.default, 'omni_crawl_roles.default'),
    webNews: asProviderId(rawRoles.web_news, 'omni_crawl_roles.web_news'),
    devDocs: asProviderId(rawRoles.dev_docs, 'omni_crawl_roles.dev_docs'),
    semantic: asProviderId(rawRoles.semantic, 'omni_crawl_roles.semantic'),
    backup: asProviderId(rawRoles.backup, 'omni_crawl_roles.backup'),
    lastFallback: asProviderId(rawRoles.last_fallback, 'omni_crawl_roles.last_fallback'),
  });

  const rawBench = asRecord(doc.benchmark, 'benchmark');
  const rawWeights = asRecord(rawBench.weights, 'benchmark.weights');
  const weights: SearchBenchmarkWeights = Object.freeze({
    relevance: asPositiveNumber(rawWeights.relevance, 'benchmark.weights.relevance', true),
    recency: asPositiveNumber(rawWeights.recency, 'benchmark.weights.recency', true),
    citationValidity: asPositiveNumber(rawWeights.citation_validity, 'benchmark.weights.citation_validity', true),
    koreanQuality: asPositiveNumber(rawWeights.korean_quality, 'benchmark.weights.korean_quality', true),
    latency: asPositiveNumber(rawWeights.latency, 'benchmark.weights.latency', true),
    cost: asPositiveNumber(rawWeights.cost, 'benchmark.weights.cost', true),
  });
  const weightSum = weights.relevance + weights.recency + weights.citationValidity
    + weights.koreanQuality + weights.latency + weights.cost;
  if (weightSum <= 0) throw new Error('search-provider-routing policy: benchmark.weights must sum to > 0');

  const rawFreshness = asRecord(rawBench.freshness_window_days, 'benchmark.freshness_window_days');
  const freshnessEntries = {} as Record<SearchTopic, number>;
  for (const topic of SEARCH_TOPICS) {
    freshnessEntries[topic] = asPositiveNumber(rawFreshness[topic], `benchmark.freshness_window_days.${topic}`);
  }

  const rawCosts = asRecord(rawBench.provider_unit_cost_usd, 'benchmark.provider_unit_cost_usd');
  const costEntries = {} as Record<SearchRouteProviderId, number>;
  for (const providerId of SEARCH_ROUTE_PROVIDERS) {
    costEntries[providerId] = asPositiveNumber(rawCosts[providerId], `benchmark.provider_unit_cost_usd.${providerId}`, true);
  }

  const rawTopics = asRecord(rawBench.topics, 'benchmark.topics');
  const topicLabels = {} as Record<SearchBenchmarkTopic, string>;
  for (const topic of SEARCH_BENCHMARK_TOPICS) {
    const label = rawTopics[topic];
    if (typeof label !== 'string' || !label.trim()) {
      throw new Error(`search-provider-routing policy: benchmark.topics.${topic} must be a non-empty string`);
    }
    topicLabels[topic] = label.trim();
  }

  const rawRoutes = asRecord(doc.routes, 'routes');
  const routeEntries = {} as Record<SearchTopic, readonly SearchRouteProviderId[]>;
  for (const topic of SEARCH_TOPICS) {
    const list = rawRoutes[topic];
    if (!Array.isArray(list) || list.length === 0) {
      throw new Error(`search-provider-routing policy: routes.${topic} must be a non-empty provider list`);
    }
    const parsed = list.map((item, idx) => asProviderId(item, `routes.${topic}[${idx}]`));
    routeEntries[topic] = enforceLastFallbackOrder(parsed, omniCrawlRoles.lastFallback);
  }

  const rawMeta = doc.benchmark_meta ? asRecord(doc.benchmark_meta, 'benchmark_meta') : {};
  const source = typeof rawMeta.source === 'string' && rawMeta.source.trim()
    ? rawMeta.source.trim() : 'omni-crawl-policy';
  const updatedAt = typeof rawMeta.updated_at === 'string' && rawMeta.updated_at.trim()
    ? rawMeta.updated_at.trim() : null;

  return Object.freeze({
    version: 1,
    omniCrawlRoles,
    benchmark: Object.freeze({
      weights,
      latencyBudgetMs: asPositiveNumber(rawBench.latency_budget_ms, 'benchmark.latency_budget_ms'),
      maxUnitCostUsd: asPositiveNumber(rawBench.max_unit_cost_usd, 'benchmark.max_unit_cost_usd'),
      freshnessWindowDays: Object.freeze(freshnessEntries),
      providerUnitCostUsd: Object.freeze(costEntries),
      topics: Object.freeze(topicLabels),
    }),
    routes: Object.freeze(routeEntries),
    benchmarkMeta: Object.freeze({ source, updatedAt }),
  });
}

export function loadSearchRoutingPolicy(policyPath = SEARCH_PROVIDER_ROUTING_POLICY_PATH): SearchRoutingPolicy {
  return parseSearchRoutingPolicyYaml(readFileSync(policyPath, 'utf8'));
}

export function serializeSearchRoutingPolicy(policy: SearchRoutingPolicy): string {
  const routes: Record<string, string[]> = {};
  for (const topic of SEARCH_TOPICS) routes[topic] = [...policy.routes[topic]];
  const freshness: Record<string, number> = {};
  for (const topic of SEARCH_TOPICS) freshness[topic] = policy.benchmark.freshnessWindowDays[topic];
  const unitCosts: Record<string, number> = {};
  for (const providerId of SEARCH_ROUTE_PROVIDERS) unitCosts[providerId] = policy.benchmark.providerUnitCostUsd[providerId];
  const topics: Record<string, string> = {};
  for (const topic of SEARCH_BENCHMARK_TOPICS) topics[topic] = policy.benchmark.topics[topic];

  return stringifyYaml({
    version: policy.version,
    omni_crawl_roles: {
      default: policy.omniCrawlRoles.default,
      web_news: policy.omniCrawlRoles.webNews,
      dev_docs: policy.omniCrawlRoles.devDocs,
      semantic: policy.omniCrawlRoles.semantic,
      backup: policy.omniCrawlRoles.backup,
      last_fallback: policy.omniCrawlRoles.lastFallback,
    },
    benchmark: {
      weights: {
        relevance: policy.benchmark.weights.relevance,
        recency: policy.benchmark.weights.recency,
        citation_validity: policy.benchmark.weights.citationValidity,
        korean_quality: policy.benchmark.weights.koreanQuality,
        latency: policy.benchmark.weights.latency,
        cost: policy.benchmark.weights.cost,
      },
      latency_budget_ms: policy.benchmark.latencyBudgetMs,
      max_unit_cost_usd: policy.benchmark.maxUnitCostUsd,
      freshness_window_days: freshness,
      provider_unit_cost_usd: unitCosts,
      topics,
    },
    routes,
    benchmark_meta: {
      source: policy.benchmarkMeta.source,
      updated_at: policy.benchmarkMeta.updatedAt,
    },
  });
}

export function writeSearchRoutingPolicy(policyPath: string, policy: SearchRoutingPolicy): void {
  writeFileSync(policyPath, serializeSearchRoutingPolicy(policy), 'utf8');
}

// 출처: SEARCH-PROVIDER-TOPIC-BENCH-ROUTING (graphs/policies/search-provider-routing.yaml) —
// omni-crawl role routing loaded from YAML SSOT (no hardcoded provider order in TS).
export const DEFAULT_SEARCH_ROUTING_POLICY: SearchRoutingPolicy = loadSearchRoutingPolicy();
export const SEARCH_OMNI_CRAWL_ROLES: OmniCrawlRoleMap = DEFAULT_SEARCH_ROUTING_POLICY.omniCrawlRoles;
export const SEARCH_PROVIDER_ROUTES: SearchRouteTable = DEFAULT_SEARCH_ROUTING_POLICY.routes;

/** Fixed codes only — never provider error text, never a credential. */
export type SearchProviderUnavailableReason =
  | 'no-adapter' // no web-search adapter for this provider is registered in this runtime
  | 'disabled' // the structured config gate turns it off
  | 'credential-missing' // adapter present, credential presence check says no
  | 'credential-check-failed' // the credential store read threw
  | 'credential-check-timeout' // the credential store read did not settle within the caller budget
  | 'credential-check-cancelled' // the caller cancelled the turn while the read was pending
  | 'not-ready'; // caller-supplied snapshot did not include it as ready

export interface SearchProviderAvailability {
  provider: string;
  available: boolean;
  reason?: SearchProviderUnavailableReason;
}

export interface SearchProviderSelection {
  topic: SearchTopic;
  /** First available provider on the topic's route; null = every routed provider is unavailable. */
  chosen: string | null;
  /** Available providers after `chosen`, in route order (the fallback cascade in `on` mode). */
  fallbacks: string[];
  skipped: Array<{ provider: string; reason: SearchProviderUnavailableReason }>;
}

/** Loud failure code when a topic's whole route is unavailable — never a silent empty result. */
export const SEARCH_ROUTE_EXHAUSTED = 'SEARCH_ROUTE_EXHAUSTED';
export const SEARCH_ROUTING_CATEGORY = 'search';
export const SEARCH_PROVIDER_SELECTED_EVENT = 'provider-selected';

export function searchRouteFor(
  topic: SearchTopic,
  routes: SearchRouteTable = SEARCH_PROVIDER_ROUTES,
): readonly SearchRouteProviderId[] {
  return routes[topic] ?? routes.default;
}

export function omniCrawlRoleForTopic(topic: SearchTopic): keyof OmniCrawlRoleMap {
  if (topic === 'dev-docs') return 'devDocs';
  if (topic === 'web-news' || topic === 'market-outlook' || topic === 'current-affairs') return 'webNews';
  if (topic === 'semantic' || topic === 'academic') return 'semantic';
  return 'default';
}

export interface SearchProviderProbeDeps {
  /** Adapters registered in this runtime (the web-search registry snapshot). */
  registered: readonly WebSearchProvider[];
  /** Structured config gate; false = `disabled`. Absent = no gate known for that id. */
  isEnabled?: (providerId: string) => boolean | undefined;
  signal?: AbortSignal;
  timeoutMs?: number;
}

/** Presence-only readiness of one adapter. Throws are classified, not swallowed into a bare false. */
export async function probeSearchProviderReadiness(
  provider: WebSearchProvider,
  signal?: AbortSignal,
  timeoutMs = SEARCH_REQUEST_TIMEOUT_MS,
): Promise<SearchProviderAvailability> {
  try {
    const ready = await runSearchWithDeadline(async scope => {
      scope.throwIfAborted();
      return provider.availableAsync ? provider.availableAsync(scope) : provider.available();
    }, signal, timeoutMs);
    return ready ? { provider: provider.id, available: true } : { provider: provider.id, available: false, reason: 'credential-missing' };
  } catch (error) {
    // runSearchWithDeadline rejects deadline AND cancel with one structured code (SearchDeadlineError · search-web-deadline.ts);
    // the caller's own signal separates a cancelled turn from a store that did not answer in time. Never message text.
    const deadline = typeof error === 'object' && error !== null && (error as { code?: unknown }).code === SEARCH_DEADLINE_CODE;
    const reason = signal?.aborted ? 'credential-check-cancelled'
      : deadline ? 'credential-check-timeout' : 'credential-check-failed';
    return { provider: provider.id, available: false, reason };
  }
}

/** Which of `providerIds` are usable right now. No network call: adapters' readiness checks read config/typed stores only. */
export async function probeSearchProviderAvailability(
  providerIds: readonly string[],
  deps: SearchProviderProbeDeps,
): Promise<SearchProviderAvailability[]> {
  return Promise.all(providerIds.map(async (id): Promise<SearchProviderAvailability> => {
    if (deps.isEnabled?.(id) === false) {
      return { provider: id, available: false, reason: 'disabled' };
    }
    const adapter = deps.registered.find(provider => provider.id === id);
    if (!adapter) {
      return { provider: id, available: false, reason: 'no-adapter' };
    }
    return probeSearchProviderReadiness(adapter, deps.signal, deps.timeoutMs);
  }));
}

/** First available provider on the topic route; every unavailable routed provider is reported with its reason. */
export function selectSearchProvider(
  topic: SearchTopic,
  availability: readonly SearchProviderAvailability[],
  routes: SearchRouteTable = SEARCH_PROVIDER_ROUTES,
): SearchProviderSelection {
  const ordered: string[] = [];
  const skipped: SearchProviderSelection['skipped'] = [];
  for (const id of searchRouteFor(topic, routes)) {
    const entry = availability.find(candidate => candidate.provider === id);
    if (entry?.available) ordered.push(id);
    else skipped.push({ provider: id, reason: entry?.reason ?? 'not-ready' });
  }
  return { topic, chosen: ordered[0] ?? null, fallbacks: ordered.slice(1), skipped };
}

/** Message carried as a failed-evidence error when `on` mode has no routed provider. Fixed codes only. */
export function searchRouteExhaustedMessage(selection: SearchProviderSelection): string {
  return `${SEARCH_ROUTE_EXHAUSTED}: no available search provider for topic ${selection.topic} (${
    selection.skipped.map(entry => `${entry.provider}=${entry.reason}`).join(', ')})`;
}

/** `search.provider-selected` — allowlisted fields only; no query text, no credential, no provider error text. */
export function emitSearchProviderSelected(
  selection: SearchProviderSelection,
  context: {
    mode: SearchRoutingMode;
    legacy: string | null;
    routeSource?: string;
    omniCrawlRole?: keyof OmniCrawlRoleMap;
  },
): void {
  debug.log(SEARCH_ROUTING_CATEGORY, SEARCH_PROVIDER_SELECTED_EVENT, {
    topic: selection.topic,
    mode: context.mode,
    chosen: selection.chosen,
    legacy: context.legacy,
    divergent: selection.chosen !== context.legacy,
    fallbacks: [...selection.fallbacks],
    skipped: selection.skipped.map(entry => ({ provider: entry.provider, reason: entry.reason })),
    ...(context.routeSource ? { routeSource: context.routeSource } : {}),
    ...(context.omniCrawlRole ? { omniCrawlRole: context.omniCrawlRole } : {}),
  }, selection.chosen ? undefined : { level: 'warn' });
}
