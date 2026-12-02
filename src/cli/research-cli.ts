import type { Command } from 'commander';
import { readFileSync } from 'node:fs';
import { debug } from '../debug/log.js';
import { isLiveDetailOn } from '../live/detail-switch.js';
import { dispatchResearchOmniSearch, getAvailableResearchSearchEngineIdsAsync, type OmniSearchResult } from '../skills/tools/omni-search.js';
import { probeResearchWebSearchProvidersAsync, type WebSearchProvider } from '../web-search/index.js';
import {
  DEFAULT_SEARCH_BENCHMARK_CASES, deriveRoutingPolicyFromBenchmark, runSearchProviderBenchmark,
  type SearchBenchmarkCase,
} from '../web-search/benchmark.js';
import {
  SEARCH_PROVIDER_ROUTING_POLICY_PATH, SEARCH_TOPICS, emitSearchProviderSelected, isSearchTopic,
  loadSearchRoutingPolicy, omniCrawlRoleForTopic, searchRouteExhaustedMessage, selectSearchProvider,
  writeSearchRoutingPolicy, type SearchProviderAvailability, type SearchTopic,
} from '../web-search/routing.js';

export interface ResearchCliDeps {
  readonly out?: { log: (line: string) => void; error: (line: string) => void };
  readonly search?: typeof dispatchResearchOmniSearch;
  readonly availableEngines?: () => string[] | Promise<string[]>;
  readonly probe?: () => Promise<{ providers: WebSearchProvider[]; allProviders?: WebSearchProvider[]; availability: SearchProviderAvailability[] }>;
  readonly policyPath?: string;
  readonly now?: () => number;
  readonly maxDetailOn?: (runId?: string) => boolean;
  readonly log?: typeof debug.log;
  readonly registerLogSink?: (surface: string) => Promise<unknown>;
}

interface ResearchCliOpts {
  engines?: string;
  limit: string;
  json?: boolean;
  probe?: boolean;
  topic?: string;
  benchmark?: boolean;
  benchmarkCases?: string;
  policy?: string;
  writePolicy?: boolean;
}

async function initStandaloneSink(registerLogSink?: (surface: string) => Promise<unknown>): Promise<void> {
  // 독립 CLI 프로세스는 데몬의 StoreSink 를 상속하지 않는다. Sink 등록이 없으면
  // debug.log 이벤트가 파일 trail 에만 남아 `eln logs` 에서 관측되지 않는다.
  try {
    const register = registerLogSink
      ?? (async (surface: string) => (await import('../domains/standalone-log-sink.js')).registerStandaloneLogSink(surface));
    await register('research');
  } catch { /* fail-open: logging must not prevent research */ }
}

function loadBenchmarkCasesInput(casesPath: string | undefined): SearchBenchmarkCase[] {
  if (!casesPath) return [...DEFAULT_SEARCH_BENCHMARK_CASES];
  const parsed: unknown = JSON.parse(readFileSync(casesPath, 'utf8'));
  if (!Array.isArray(parsed)) throw new Error('benchmark cases file must be a JSON array');
  return parsed as SearchBenchmarkCase[];
}

async function runProbeCommand(
  opts: ResearchCliOpts,
  deps: ResearchCliDeps,
  out: { log: (line: string) => void; error: (line: string) => void },
  log: typeof debug.log,
): Promise<void> {
  const policyPath = opts.policy ?? deps.policyPath ?? SEARCH_PROVIDER_ROUTING_POLICY_PATH;
  const policy = loadSearchRoutingPolicy(policyPath);
  const probed = await (deps.probe ?? (() => probeResearchWebSearchProvidersAsync()))();
  log('search.benchmark', 'availability-probed', {
    probedAt: new Date((deps.now ?? Date.now)()).toISOString(),
    providers: probed.availability.map(entry => ({
      provider: entry.provider,
      available: entry.available,
      ...(entry.reason ? { reason: entry.reason } : {}),
    })),
  });
  const payload = {
    probe: true,
    policyPath,
    availability: probed.availability,
    omniCrawlRoles: policy.omniCrawlRoles,
    benchmarkMeta: policy.benchmarkMeta,
    routes: policy.routes,
  };
  if (opts.json) {
    out.log(JSON.stringify(payload));
    return;
  }
  const lines = [`research --probe (${policyPath})`];
  for (const entry of probed.availability) {
    lines.push(`  ${entry.provider}: ${entry.available ? 'available' : `unavailable (${entry.reason ?? 'not-ready'})`}`);
  }
  out.log(lines.join('\n'));
}

async function runBenchmarkCommand(
  opts: ResearchCliOpts,
  deps: ResearchCliDeps,
  out: { log: (line: string) => void; error: (line: string) => void },
): Promise<void> {
  const policyPath = opts.policy ?? deps.policyPath ?? SEARCH_PROVIDER_ROUTING_POLICY_PATH;
  const basePolicy = loadSearchRoutingPolicy(policyPath);
  const cases = loadBenchmarkCasesInput(opts.benchmarkCases);
  const probed = await (deps.probe ?? (() => probeResearchWebSearchProvidersAsync()))();
  const report = await runSearchProviderBenchmark(cases, {
    providers: probed.allProviders ?? probed.providers,
    policy: basePolicy,
    now: deps.now,
  });
  const update = deriveRoutingPolicyFromBenchmark(basePolicy, report);
  const wrotePolicy = Boolean(opts.writePolicy && update.updated);
  if (wrotePolicy) writeSearchRoutingPolicy(policyPath, update.policy);
  const summary = {
    benchmark: true,
    policyPath,
    wrotePolicy,
    report,
    update: {
      updated: update.updated,
      ...(update.reason ? { reason: update.reason } : {}),
      diffs: update.diffs,
      skippedTopics: update.skippedTopics,
      benchmarkMeta: update.policy.benchmarkMeta,
    },
  };
  if (opts.json) {
    out.log(JSON.stringify(summary));
    return;
  }
  const lines = [`research --benchmark (${report.cells.length} cells · updated=${update.updated} · wrote=${wrotePolicy})`];
  for (const diff of update.diffs) {
    lines.push(`  ${diff.topic}: leader=${diff.leader} order=${diff.after.join(' > ')}`);
  }
  if (!update.updated) lines.push(`  skipped: ${update.reason ?? 'empty-benchmark'}`);
  out.log(lines.join('\n'));
}

async function runTopicRoutedSearch(
  query: string,
  topic: SearchTopic,
  limit: number,
  opts: ResearchCliOpts,
  deps: ResearchCliDeps,
  out: { log: (line: string) => void; error: (line: string) => void },
  log: typeof debug.log,
): Promise<void> {
  const policyPath = opts.policy ?? deps.policyPath ?? SEARCH_PROVIDER_ROUTING_POLICY_PATH;
  const policy = loadSearchRoutingPolicy(policyPath);
  const probed = await (deps.probe ?? (() => probeResearchWebSearchProvidersAsync()))();
  const selection = selectSearchProvider(topic, probed.availability, policy.routes);
  const legacy = probed.providers[0]?.id ?? null;
  const role = omniCrawlRoleForTopic(topic);
  emitSearchProviderSelected(selection, { mode: 'on', legacy, routeSource: policy.benchmarkMeta.source, omniCrawlRole: role });
  if (deps.log) {
    deps.log('search', 'provider-selected', {
      topic: selection.topic,
      mode: 'on',
      chosen: selection.chosen,
      legacy,
      fallbacks: [...selection.fallbacks],
      skipped: selection.skipped,
      routeSource: policy.benchmarkMeta.source,
      omniCrawlRole: role,
    });
  }
  if (!selection.chosen) {
    const message = searchRouteExhaustedMessage(selection);
    out.error(`research: ${message}`);
    process.exitCode = 1;
    return;
  }

  const orderedIds = [selection.chosen, ...selection.fallbacks];
  const mergedPerEngine: OmniSearchResult['metadata']['perEngine'] = {};
  const attempted: string[] = [];
  const now = deps.now ?? Date.now;
  for (const providerId of orderedIds) {
    attempted.push(providerId);
    log('research.query', 'query', { query, engine: providerId, limit, topic });
    if (deps.search) {
      const res = await deps.search({ query, engines: [providerId], limit }, {
        onEngine: event => {
          if (event.phase === 'complete') {
            log('research.result', 'result', {
              query, topic, engine: event.engine, hits: event.hits, durationMs: event.durationMs,
              ...(event.error ? { error: event.error } : {}),
            });
          }
        },
      });
      Object.assign(mergedPerEngine, res.metadata.perEngine);
      const engineMeta = res.metadata.perEngine[providerId];
      if (engineMeta && !engineMeta.error && engineMeta.hits > 0) {
        out.log(opts.json ? JSON.stringify({
          query, topic, route: orderedIds, chosen: providerId, selection,
          ...res, metadata: { ...res.metadata, perEngine: mergedPerEngine },
        }) : res.output);
        return;
      }
      continue;
    }

    const adapter = probed.providers.find(provider => provider.id === providerId);
    if (!adapter) continue;
    const startedAt = now();
    try {
      const res = await adapter.search({ query, limit });
      const durationMs = Math.max(0, res.durationMs > 0 ? res.durationMs : now() - startedAt);
      mergedPerEngine[providerId] = { hits: res.hits.length, durationMs };
      log('research.result', 'result', { query, topic, engine: providerId, hits: res.hits.length, durationMs });
      if (res.hits.length > 0) {
        const hitLines = res.hits.map(hit => `- [${hit.title}](${hit.url})${hit.snippet ? ` — ${hit.snippet}` : ''}`);
        const output = [
          `omni_search "${query}" (topic=${topic} · provider=${providerId}) — ${res.hits.length} hits`,
          ...hitLines,
        ].join('\n');
        out.log(opts.json ? JSON.stringify({
          query,
          topic,
          route: orderedIds,
          chosen: providerId,
          selection,
          output,
          metadata: { perEngine: mergedPerEngine, totalHits: res.hits.length, merge: 'interleave' },
        }) : output);
        return;
      }
    } catch (error) {
      const errMsg = error instanceof Error ? error.message : String(error);
      const durationMs = Math.max(0, now() - startedAt);
      mergedPerEngine[providerId] = { hits: 0, durationMs, error: errMsg };
      log('research.result', 'result', { query, topic, engine: providerId, hits: 0, durationMs, error: errMsg });
    }
  }
  const exhausted = `${searchRouteExhaustedMessage(selection)} (attempted=${attempted.join('>')})`;
  out.error(`research: ${exhausted}`);
  process.exitCode = 1;
}

export function registerResearchCommand(program: Command, deps: ResearchCliDeps = {}): void {
  const out = deps.out ?? console;
  program.command('research [query...]')
    .description('여러 웹 검색 엔진으로 조사 (사용 가능한 provider 를 병렬 검색)')
    .option('--engines <ids>', '검색 엔진 ID (쉼표로 구분; 기본: 사용 가능한 전체)')
    .option('--limit <count>', '엔진당 결과 수 (1~20)', '5')
    .option('--probe', '검색 호출 전 환경별 검색 서비스 보유 상태와 라우팅 정책만 점검')
    .option('--topic <topic>', `토픽/의도 기반 라우팅 (${SEARCH_TOPICS.join('|')})`)
    .option('--benchmark', '5공급자×6토픽 벤치마크 실행 및 라우팅 갱신안 산출')
    .option('--benchmark-cases <path>', '벤치마크 입력 JSON 파일 경로')
    .option('--policy <path>', '라우팅 정책 YAML 경로 재정의')
    .option('--write-policy', '벤치마크 성공 시 --policy YAML 을 갱신 저장')
    .option('--json', '결과와 엔진별 메타데이터를 JSON 으로 출력')
    .action(async (parts: string[] = [], opts: ResearchCliOpts) => {
      const log = deps.log ?? ((category: string, event: string, data?: unknown) => debug.log(category, event, data));

      if (opts.topic !== undefined && opts.engines !== undefined) {
        out.error('research: --topic 과 --engines 는 동시에 사용할 수 없습니다.');
        process.exitCode = 2;
        return;
      }
      if ([Boolean(opts.probe), Boolean(opts.benchmark), opts.topic !== undefined].filter(Boolean).length > 1) {
        out.error('research: --probe, --benchmark, --topic 중 하나만 지정하세요.');
        process.exitCode = 2;
        return;
      }

      if (opts.probe) {
        await initStandaloneSink(deps.registerLogSink);
        try {
          await runProbeCommand(opts, deps, out, log);
        } catch (error) {
          out.error(`research: ${error instanceof Error ? error.message : String(error)}`);
          process.exitCode = 1;
        }
        return;
      }

      if (opts.benchmark) {
        await initStandaloneSink(deps.registerLogSink);
        try {
          await runBenchmarkCommand(opts, deps, out);
        } catch (error) {
          out.error(`research: ${error instanceof Error ? error.message : String(error)}`);
          process.exitCode = 1;
        }
        return;
      }

      const query = parts.join(' ').trim();
      const limit = Number(opts.limit);
      if (opts.topic !== undefined) {
        if (!query || !Number.isInteger(limit) || limit < 1 || limit > 20 || !isSearchTopic(opts.topic)) {
          out.error(`research: 질의와 --limit (1~20), --topic (${SEARCH_TOPICS.join(', ')})을 확인하세요.`);
          process.exitCode = 2;
          return;
        }
        await initStandaloneSink(deps.registerLogSink);
        try {
          await runTopicRoutedSearch(query, opts.topic, limit, opts, deps, out, log);
        } catch (error) {
          out.error(`research: ${error instanceof Error ? error.message : String(error)}`);
          process.exitCode = 1;
        }
        return;
      }

      const engines = opts.engines?.split(',').map(id => id.trim()).filter(Boolean);
      const available = await (deps.availableEngines ?? getAvailableResearchSearchEngineIdsAsync)();
      const unknown = engines?.filter(id => !available.some(p => p.toLowerCase() === id.toLowerCase())) ?? [];
      if (!query || !Number.isInteger(limit) || limit < 1 || limit > 20 || (opts.engines !== undefined && !engines?.length) || unknown.length) {
        out.error(unknown.length ? `research: 사용할 수 없는 엔진: ${unknown.join(', ')} (사용 가능: ${available.join(', ') || '없음'})`
          : 'research: 질의와 --limit (1~20), --engines (쉼표로 구분한 사용 가능한 ID)를 확인하세요.');
        process.exitCode = 2;
        return;
      }

      await initStandaloneSink(deps.registerLogSink);

      const maxDetailOn = deps.maxDetailOn ?? isLiveDetailOn;
      const runId = process.env.ELANOUS_RUN_ID?.trim() || undefined;
      const started = Date.now();
      const wanted = engines?.length ? available.filter(id => engines.some(e => e.toLowerCase() === id.toLowerCase())) : available;
      const seenSources = new Set<string>();
      if (!wanted.length) log('research.query', 'query', { query, engines: [], limit });
      for (const engine of wanted) log('research.query', 'query', { query, engine, limit });
      try {
        const result = await (deps.search ?? dispatchResearchOmniSearch)({ query, ...(engines?.length ? { engines } : {}), limit }, {
          onEngine: event => {
            if (event.phase === 'complete') log('research.result', 'result', { query, engine: event.engine, hits: event.hits, durationMs: event.durationMs, ...(event.error ? { error: event.error } : {}) });
          },
          onSource: source => {
            if (maxDetailOn(runId)) {
              const dedup = seenSources.has(source.url);
              seenSources.add(source.url);
              log('research.source', 'source', { url: source.url, title: source.title, engine: source.engine, dedup });
            }
          },
        });
        // An empty registry has no per-engine completion callback; preserve a summary observation.
        if (!Object.keys(result.metadata.perEngine).length) log('research.result', 'result', { query, engines: [], hits: 0, durationMs: Date.now() - started });
        out.log(opts.json ? JSON.stringify({ query, ...result }) : result.output);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        log('research.result', 'result', { query, hits: 0, durationMs: Date.now() - started, error: message });
        out.error(`research: ${message}`);
        process.exitCode = 1;
      }
    });
}
