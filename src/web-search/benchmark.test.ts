// SEARCH-PROVIDER-TOPIC-BENCH-ROUTING — isolated test-universe verification of:
//  (1) service availability probe first,
//  (2) 5 providers (Firecrawl + Firecrawl Dev Index, Tavily, Exa, Brave, ddg-free) x 6 topics
//      (시장 전망, 시사, 기업 IR, 기술 문서, 한국어 로컬, 학술) quantitative benchmark across all 6 metrics,
//  (3) benchmark-driven YAML routing update + live per-axis routing verification,
//  (4) failure paths (unavailable/call failures + empty benchmark refusal),
//  (5) edge cases (bulk input + extra provider/topic independent deferral) + brave/firecrawl-dev adapters.
import { afterEach, beforeEach, expect, mock, spyOn, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { debug } from '../debug/log.js';
import { createResearchAxisSearcher } from '../research/axis-fanout.js';
import { buildBraveWebSearchProvider } from './brave.js';
import { buildFirecrawlDevWebSearchProvider } from './firecrawl.js';
import {
  SEARCH_BENCHMARK_CATEGORY, SEARCH_BENCHMARK_PROVIDERS,
  deriveRoutingPolicyFromBenchmark, runSearchProviderBenchmark, type SearchBenchmarkCase,
} from './benchmark.js';
import type { WebSearchHit, WebSearchProvider } from './provider.js';
import {
  DEFAULT_SEARCH_ROUTING_POLICY, SEARCH_BENCHMARK_TOPICS,
  loadSearchRoutingPolicy, writeSearchRoutingPolicy, type SearchBenchmarkTopic,
} from './routing.js';

const fixtureNowMs = Date.parse('2026-12-01T06:00:00Z');
const msPerDay = 86_400_000;

interface SyntheticSpec {
  id: string;
  available?: boolean;
  failTopics?: readonly string[];
  latencyByTopic?: Partial<Record<SearchBenchmarkTopic, number>>;
  hitsFor: (topic: SearchBenchmarkTopic, query: string) => WebSearchHit[];
}

function makeSyntheticProvider(
  spec: SyntheticSpec,
  callOrder: string[],
): { provider: WebSearchProvider; calls: string[] } {
  const calls: string[] = [];
  const provider: WebSearchProvider = {
    id: spec.id,
    displayName: `synthetic ${spec.id}`,
    available: () => spec.available !== false,
    availableAsync: async () => spec.available !== false,
    async search(query) {
      callOrder.push(`search:${spec.id}`);
      calls.push(query.query);
      const topic = topicFromQuery(query.query);
      if (spec.failTopics?.includes(topic)) {
        throw new Error(`${spec.id} synthetic 503`);
      }
      return {
        providerName: spec.id,
        durationMs: spec.latencyByTopic?.[topic] ?? 400,
        hits: spec.hitsFor(topic, query.query),
      };
    },
  };
  return { provider, calls };
}

function topicFromQuery(query: string): SearchBenchmarkTopic {
  if (query.includes('반도체 전망')) return 'market-outlook';
  if (query.includes('금리 속보')) return 'current-affairs';
  if (query.includes('실적 공시')) return 'corporate-ir';
  if (query.includes('API reference')) return 'dev-docs';
  if (query.includes('서울 교통')) return 'korean-local';
  return 'academic';
}

const sixTopicCases: readonly SearchBenchmarkCase[] = [
  { id: 'c-market', topic: 'market-outlook', query: '2026 반도체 전망 HBM 수요', expectedTerms: ['반도체', 'HBM', '전망'], koreanExpected: true },
  { id: 'c-news', topic: 'current-affairs', query: '오늘 한국은행 금리 속보 발표', expectedTerms: ['한국은행', '금리', '발표'], koreanExpected: true },
  { id: 'c-ir', topic: 'corporate-ir', query: '삼성전자 분기 실적 공시 DART IR', expectedTerms: ['삼성전자', '실적', '공시', 'IR'], koreanExpected: true },
  { id: 'c-docs', topic: 'dev-docs', query: 'Firecrawl API reference TypeScript SDK', expectedTerms: ['Firecrawl', 'API', 'TypeScript', 'SDK'], koreanExpected: false },
  { id: 'c-kr', topic: 'korean-local', query: '서울 교통 심야버스 노선 안내', expectedTerms: ['서울', '심야버스', '노선'], koreanExpected: true },
  { id: 'c-acad', topic: 'academic', query: 'transformer retrieval augmented generation benchmark paper', expectedTerms: ['transformer', 'retrieval', 'benchmark'], koreanExpected: false },
];

let events: Array<{ category: string; event: string; data: Record<string, unknown>; level?: string }> = [];
let onDebugLog: ((category: string, event: string) => void) | undefined;
const tempDirs: string[] = [];

beforeEach(() => {
  events = [];
  onDebugLog = undefined;
  spyOn(debug, 'log').mockImplementation(((category: string, event: string, data?: unknown, opts?: { level?: string }) => {
    events.push({ category, event, data: (data ?? {}) as Record<string, unknown>, ...(opts?.level ? { level: opts.level } : {}) });
    onDebugLog?.(category, event);
  }) as typeof debug.log);
});

afterEach(() => {
  mock.restore();
  while (tempDirs.length > 0) rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

function buildFullMatrixProviders(callOrder: string[]) {
  // Intentionally make Brave beat Firecrawl/Tavily on `korean-local`, Tavily lead `current-affairs` & `market-outlook`,
  // Firecrawl lead `corporate-ir`, Firecrawl-Dev lead `dev-docs`, Exa lead `academic`, and ddg-free weak/stale.
  const strongHit = (id: string, title: string, snippet: string, ageDays: number): WebSearchHit => ({
    url: `https://${id}.example.org/doc`,
    title,
    snippet,
    publishedAt: fixtureNowMs - ageDays * msPerDay,
  });
  const weakHit = (id: string): WebSearchHit => ({
    url: `https://${id}.example.org/generic`,
    title: 'generic page',
    snippet: 'unrelated stub',
    publishedAt: fixtureNowMs - 900 * msPerDay,
  });

  return [
    makeSyntheticProvider({
      id: 'firecrawl',
      latencyByTopic: { 'corporate-ir': 500, 'korean-local': 2500 },
      hitsFor: (topic) => topic === 'corporate-ir'
        ? [strongHit('firecrawl', '삼성전자 실적 공시 IR 보고서', 'DART 분기 실적 공시 IR 원문', 2)]
        : topic === 'market-outlook'
          ? [strongHit('firecrawl', '반도체 HBM 전망 요약', '2026 반도체 수요 전망', 5)]
          : [weakHit('firecrawl')],
    }, callOrder),
    makeSyntheticProvider({
      id: 'firecrawl-dev',
      latencyByTopic: { 'dev-docs': 350 },
      hitsFor: (topic) => topic === 'dev-docs'
        ? [strongHit('firecrawl-dev', 'Firecrawl API TypeScript SDK Reference', 'Official Firecrawl API TypeScript SDK passage', 10)]
        : [weakHit('firecrawl-dev')],
    }, callOrder),
    makeSyntheticProvider({
      id: 'tavily',
      latencyByTopic: { 'market-outlook': 300, 'current-affairs': 250 },
      hitsFor: (topic) => topic === 'market-outlook'
        ? [strongHit('tavily', '2026 반도체 HBM 수요 전망', '최신 반도체 HBM 시장 전망 리포트', 1)]
        : topic === 'current-affairs'
          ? [strongHit('tavily', '한국은행 금리 발표 속보', '오늘 한국은행 기준금리 발표 기사', 0.2)]
          : [weakHit('tavily')],
    }, callOrder),
    makeSyntheticProvider({
      id: 'exa',
      latencyByTopic: { academic: 320 },
      hitsFor: (topic) => topic === 'academic'
        ? [strongHit('exa', 'Transformer Retrieval Benchmark Paper', 'Peer-reviewed transformer retrieval augmented generation benchmark', 30)]
        : [weakHit('exa')],
    }, callOrder),
    makeSyntheticProvider({
      id: 'brave',
      latencyByTopic: { 'korean-local': 280 },
      hitsFor: (topic) => topic === 'korean-local'
        ? [strongHit('brave', '서울 심야버스 노선 안내', '서울시 교통 심야버스 전체 노선 정보', 1)]
        : [weakHit('brave')],
    }, callOrder),
    makeSyntheticProvider({
      id: 'ddg-free',
      latencyByTopic: { 'korean-local': 6500 },
      hitsFor: () => [strongHit('ddg-free', '서울 심야버스 노선', '서울 심야버스 노선 요약', 1)],
    }, callOrder),
  ];
}

test('5 providers (+ firecrawl-dev) x 6 topics benchmark probes first, scores 6 metrics, updates YAML routes & drives live routing', async () => {
  const callOrder: string[] = [];
  const entries = buildFullMatrixProviders(callOrder);
  const wrappedEvents: string[] = [];
  onDebugLog = (category, event) => {
    if (category === SEARCH_BENCHMARK_CATEGORY) wrappedEvents.push(event);
    if (event === 'availability-probed') callOrder.push('probe');
  };

  const report = await runSearchProviderBenchmark(sixTopicCases, {
    providers: entries.map(entry => entry.provider),
    now: () => fixtureNowMs,
    verifyCitation: url => url.startsWith('https://'),
  });

  // Step 1: Availability probe ran strictly before any provider search call.
  expect(callOrder[0]).toBe('probe');
  expect(report.providers).toEqual([...SEARCH_BENCHMARK_PROVIDERS, 'firecrawl-dev']);
  expect(report.topics).toEqual([...SEARCH_BENCHMARK_TOPICS]);
  // 5 providers x 6 topics = 30 cells + firecrawl-dev on dev-docs = 31 cells.
  expect(report.cells).toHaveLength(31);
  for (const cell of report.cells) {
    expect(cell.status).toBe('ok');
    expect(cell.metrics.relevance).toBeGreaterThanOrEqual(0);
    expect(cell.metrics.recency).toBeGreaterThanOrEqual(0);
    expect(cell.metrics.citationValidity).toBe(1);
    expect(cell.metrics.koreanQuality).toBeGreaterThanOrEqual(0);
    expect(cell.metrics.latencyMs).toBeGreaterThan(0);
    expect(cell.metrics.costUsd).toBeGreaterThanOrEqual(0);
    expect(cell.metrics.compositeScore).toBeGreaterThan(0);
  }

  // Step 2: Benchmark results update routing policy & contrast diffs.
  const update = deriveRoutingPolicyFromBenchmark(DEFAULT_SEARCH_ROUTING_POLICY, report);
  expect(update.updated).toBe(true);
  expect(update.policy.benchmarkMeta.source).toBe('benchmark');
  expect(update.policy.routes['market-outlook'][0]).toBe('tavily');
  expect(update.policy.routes['current-affairs'][0]).toBe('tavily');
  expect(update.policy.routes['corporate-ir'][0]).toBe('firecrawl');
  expect(update.policy.routes['dev-docs'][0]).toBe('firecrawl-dev');
  // Brave won korean-local in the benchmark (changing from default firecrawl-first order), while ddg-free stays LAST!
  expect(update.policy.routes['korean-local'][0]).toBe('brave');
  expect(update.policy.routes['korean-local'].at(-1)).toBe('ddg-free');
  expect(update.policy.routes.academic[0]).toBe('exa');
  expect(update.diffs.find(diff => diff.topic === 'korean-local')?.changed).toBe(true);
  for (const topic of SEARCH_BENCHMARK_TOPICS) {
    expect(update.policy.routes[topic].at(-1)).toBe('ddg-free');
  }

  // Step 3: Persist updated routing YAML and round-trip load it.
  const dir = mkdtempSync(join(tmpdir(), 'search-routing-policy-'));
  tempDirs.push(dir);
  const policyFile = join(dir, 'search-provider-routing.yaml');
  writeSearchRoutingPolicy(policyFile, update.policy);
  const reloaded = loadSearchRoutingPolicy(policyFile);
  expect(reloaded.routes['korean-local']).toEqual(update.policy.routes['korean-local']);
  expect(reloaded.benchmarkMeta.source).toBe('benchmark');

  // Step 4: Live research axis searcher consumes the benchmark-updated route table without fixed order.
  const braveOnlyCalls: string[] = [];
  const liveProviders: WebSearchProvider[] = entries.map(entry => ({
    ...entry.provider,
    async search(query, signal) {
      if (entry.provider.id === 'brave') braveOnlyCalls.push(query.query);
      return entry.provider.search(query, signal);
    },
  }));
  const search = createResearchAxisSearcher(liveProviders, () => fixtureNowMs, undefined, {
    mode: 'on',
    routes: reloaded.routes,
  });
  await search('서울 교통 심야버스 노선 안내', undefined, { searchTopic: 'korean-local' });
  expect(braveOnlyCalls).toEqual(['서울 교통 심야버스 노선 안내']);
  expect(wrappedEvents).toEqual(['availability-probed', 'completed', 'routing-updated']);
});

test('failure path: unavailable service and provider call failure are probed, skipped, and cascaded to fallback', async () => {
  const callOrder: string[] = [];
  const firecrawlMissing = makeSyntheticProvider({
    id: 'firecrawl', available: false, hitsFor: () => [],
  }, callOrder);
  const tavilyFailing = makeSyntheticProvider({
    id: 'tavily', available: true, failTopics: ['current-affairs'], hitsFor: () => [],
  }, callOrder);
  const ddgFallback = makeSyntheticProvider({
    id: 'ddg-free', available: true,
    hitsFor: () => [{ url: 'https://ddg.example.org/news', title: '한국은행 금리 발표', snippet: '한국은행 금리 발표 요약', publishedAt: fixtureNowMs }],
  }, callOrder);

  const report = await runSearchProviderBenchmark(
    [sixTopicCases[1]!],
    {
      providers: [firecrawlMissing.provider, tavilyFailing.provider, ddgFallback.provider],
      isEnabled: id => (id === 'exa' ? false : undefined),
      now: () => fixtureNowMs,
    },
  );

  // Firecrawl was unavailable (credential-missing), Exa disabled, Brave no-adapter -> ZERO calls to any of them.
  expect(firecrawlMissing.calls).toEqual([]);
  expect(report.cells.find(cell => cell.provider === 'firecrawl')).toMatchObject({
    status: 'unavailable', unavailableReason: 'credential-missing',
  });
  expect(report.cells.find(cell => cell.provider === 'exa')).toMatchObject({
    status: 'unavailable', unavailableReason: 'disabled',
  });
  expect(report.cells.find(cell => cell.provider === 'brave')).toMatchObject({
    status: 'unavailable', unavailableReason: 'no-adapter',
  });
  expect(report.cells.find(cell => cell.provider === 'tavily')).toMatchObject({
    status: 'failed', failureCount: 1, errorCode: 'provider-call-failed',
  });
  expect(report.cells.find(cell => cell.provider === 'ddg-free')).toMatchObject({
    status: 'ok', okCount: 1,
  });

  // Live axis searcher cascades from failing tavily to ddg-free fallback and records availability skips.
  const search = createResearchAxisSearcher([tavilyFailing.provider, ddgFallback.provider], () => fixtureNowMs, undefined, {
    mode: 'on',
    topic: 'current-affairs',
    availability: report.availability,
  });
  const live = await search('오늘 한국은행 금리 속보 발표', undefined, { searchTopic: 'current-affairs' });
  const result = Array.isArray(live) ? { hits: live, errors: [] } : live;
  expect(result.hits).toHaveLength(1);
  expect(result.hits[0]?.engine).toBe('ddg-free');
  expect(result.errors.some(err => err.includes('tavily'))).toBe(true);
});

test('failure path: empty or all-failed benchmark result refuses to mutate routing config and logs skip', async () => {
  const emptyReport = await runSearchProviderBenchmark([], { providers: [], now: () => fixtureNowMs });
  const emptyUpdate = deriveRoutingPolicyFromBenchmark(DEFAULT_SEARCH_ROUTING_POLICY, emptyReport);
  expect(emptyUpdate.updated).toBe(false);
  expect(emptyUpdate.reason).toBe('empty-benchmark');
  expect(emptyUpdate.policy).toBe(DEFAULT_SEARCH_ROUTING_POLICY);
  expect(emptyUpdate.diffs).toEqual([]);

  const allUnavailableReport = await runSearchProviderBenchmark(sixTopicCases, {
    providers: [],
    now: () => fixtureNowMs,
  });
  const failedUpdate = deriveRoutingPolicyFromBenchmark(DEFAULT_SEARCH_ROUTING_POLICY, allUnavailableReport);
  expect(failedUpdate.updated).toBe(false);
  expect(failedUpdate.reason).toBe('empty-benchmark');
  expect(failedUpdate.policy).toBe(DEFAULT_SEARCH_ROUTING_POLICY);
  expect(events.filter(entry => entry.category === SEARCH_BENCHMARK_CATEGORY && entry.event === 'routing-update-skipped')).toHaveLength(2);
});

test('edge cases: bulk input (300 provider-query runs) and extra provider/topic independent deferral', async () => {
  const callOrder: string[] = [];
  const entries = buildFullMatrixProviders(callOrder);
  const extraProvider = makeSyntheticProvider({ id: 'custom-extra', hitsFor: () => [] }, callOrder);
  const bulkCases: SearchBenchmarkCase[] = [];
  for (let round = 0; round < 10; round += 1) {
    for (const baseCase of sixTopicCases) {
      bulkCases.push({ ...baseCase, id: `${baseCase.id}-${round}` });
    }
  }
  bulkCases.push({
    id: 'extra-topic-1',
    topic: 'patent-law',
    query: 'USPTO semiconductor patent filing',
    expectedTerms: ['patent'],
  });

  const report = await runSearchProviderBenchmark(bulkCases, {
    providers: [...entries.map(entry => entry.provider), extraProvider.provider],
    providerIds: [...SEARCH_BENCHMARK_PROVIDERS, 'firecrawl-dev', 'custom-extra'],
    now: () => fixtureNowMs,
  });

  expect(report.totalCases).toBe(61);
  expect(report.deferredProviders).toEqual(['custom-extra']);
  expect(report.deferredTopics).toEqual(['patent-law']);
  expect(extraProvider.calls).toEqual([]);
  for (const cell of report.cells) {
    expect(cell.sampleCount).toBe(10);
    expect(cell.okCount).toBe(10);
  }
  const completedEvent = events.find(entry => entry.category === SEARCH_BENCHMARK_CATEGORY && entry.event === 'completed');
  expect(completedEvent?.data).toMatchObject({
    totalCases: 61,
    okCells: 31,
    deferredProviders: ['custom-extra'],
    deferredTopics: ['patent-law'],
  });
});

test('built-in brave and firecrawl-dev adapters respect presence-only readiness and protocol contracts', async () => {
  const seenRequests: Array<{ url: string; method: string; body?: string; headerKey?: string | null }> = [];
  const fakeFetch: typeof fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const headers = new Headers(init?.headers);
    seenRequests.push({
      url,
      method: init?.method ?? 'GET',
      body: typeof init?.body === 'string' ? init.body : undefined,
      headerKey: headers.get('x-subscription-token') ?? headers.get('authorization'),
    });
    if (url.includes('search.brave.com')) {
      return new Response(JSON.stringify({
        type: 'search',
        web: {
          results: [
            { url: 'https://docs.example.org/kr', title: 'Brave KR', description: '<b>서울</b> 안내', page_age: '2026-11-30T00:00:00Z' },
            { url: 'https://blocked.example.org/x', title: 'Blocked', description: 'skip' },
          ],
        },
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    return new Response(JSON.stringify({
      results: [
        {
          id: 'doc:firecrawl/sdk',
          url: 'https://docs.firecrawl.dev/sdk',
          title: 'Firecrawl SDK',
          passages: [{ text: 'Use client.search()', citation_url: 'https://docs.firecrawl.dev/sdk#search' }],
        },
      ],
    }), { status: 200, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;

  const brave = buildBraveWebSearchProvider({
    keyLookup: async () => 'synthetic-brave-token',
    fetch: fakeFetch,
    getEnv: () => undefined,
  });
  expect(brave.available()).toBe(false);
  expect(await brave.availableAsync?.()).toBe(true);
  const braveResult = await brave.search({ query: '서울 안내', limit: 3, blockDomains: ['blocked.example.org'] });
  expect(braveResult.providerName).toBe('brave');
  expect(braveResult.hits).toHaveLength(1);
  expect(braveResult.hits[0]).toMatchObject({
    url: 'https://docs.example.org/kr',
    title: 'Brave KR',
    snippet: '서울 안내',
  });

  const fcDev = buildFirecrawlDevWebSearchProvider(
    () => ({ apiKey: '' }),
    { keyLookup: async () => 'synthetic-fc-token', fetch: fakeFetch },
  );
  expect(fcDev.available()).toBe(false);
  expect(await fcDev.availableAsync?.()).toBe(true);
  const devResult = await fcDev.search({ query: 'firecrawl sdk', limit: 4 });
  expect(devResult.providerName).toBe('firecrawl-dev');
  expect(devResult.hits).toHaveLength(1);
  expect(devResult.hits[0]).toMatchObject({
    url: 'https://docs.firecrawl.dev/sdk',
    title: 'Firecrawl SDK',
    snippet: 'Use client.search()',
  });
  expect(seenRequests[1]?.url).toContain('/v2/search/developer');
  expect(JSON.parse(seenRequests[1]!.body!)).toEqual({ query: 'firecrawl sdk', k: 4 });
});
