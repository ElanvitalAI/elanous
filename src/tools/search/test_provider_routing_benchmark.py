"""SEARCH-PROVIDER-TOPIC-BENCH-ROUTING (0.4.6): pytest E4 verification of service probe, intent routing,
5x6 provider x topic benchmark scoring, YAML policy updating, fallback logging, and fail-closed guards.

Runs the live TypeScript modules (`src/web-search/*` and `src/cli/research-cli.ts`) via `bun -e` in isolated
temp universes — zero duplicated business logic in Python, zero live network calls.
"""
import json
import os
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[3]


def _resolve_bun_bin() -> tuple[str, dict[str, str]]:
    env = os.environ.copy()
    extra_dirs = [str(Path.home() / ".bun" / "bin"), "/opt/homebrew/bin", "/usr/local/bin"]
    cur_path = env.get("PATH", "")
    env["PATH"] = ":".join([*extra_dirs, cur_path]) if cur_path else ":".join(extra_dirs)
    bun_bin = shutil.which("bun", path=env["PATH"]) or "bun"
    return bun_bin, env


def run_bun_eval(script: str, extra_env: dict[str, str] | None = None) -> dict:
    bun_bin, env = _resolve_bun_bin()
    if extra_env:
        env.update(extra_env)
    proc = subprocess.run(
        [bun_bin, "-e", script],
        cwd=str(REPO_ROOT),
        capture_output=True,
        text=True,
        timeout=30,
        env=env,
    )
    if proc.returncode != 0:
        raise AssertionError(
            f"bun -e failed (rc={proc.returncode}):\nSTDOUT:\n{proc.stdout}\nSTDERR:\n{proc.stderr}"
        )
    return json.loads(proc.stdout.strip().splitlines()[-1])


class SearchProviderTopicBenchRoutingTest(unittest.TestCase):
    def test_provider_probe_before_routing_and_omni_crawl_roles(self):
        script = """
import { Command } from 'commander';
import { registerResearchCommand } from './src/cli/research-cli.ts';
import { _resetWebSearchProvidersForTests, addWebSearchProvider, type WebSearchProvider } from './src/web-search/index.ts';
import { SEARCH_OMNI_CRAWL_ROLES } from './src/web-search/routing.ts';

_resetWebSearchProvidersForTests(false);
const callLog = [];
function fakeProvider(id, ready = true) {
  return {
    id,
    displayName: id,
    available: () => ready,
    availableAsync: async () => {
      callLog.push(`probe:${id}`);
      return ready;
    },
    search: async (q) => {
      callLog.push(`search:${id}:${q.query}`);
      return {
        providerName: id,
        durationMs: 12,
        hits: [{ url: `https://${id}.example.test/doc`, title: `${id} result`, snippet: 'verified snippet' }],
      };
    },
  };
}
for (const id of ['firecrawl', 'firecrawl-dev', 'tavily', 'exa', 'brave', 'ddg-free']) {
  addWebSearchProvider(fakeProvider(id, true));
}

const out = [];
const err = [];
const events = [];
const program = new Command().exitOverride();
registerResearchCommand(program, {
  out: { log: (l) => out.push(l), error: (l) => err.push(l) },
  log: (category, event, data) => events.push({ category, event, data }),
  registerLogSink: async () => {},
});

await program.parseAsync(['node', 'elanous', 'research', '--probe', '--json']);
const probePayload = JSON.parse(out[0]);
const probeCallsBeforeSearch = [...callLog];

const chosenByTopic = {};
const routeOrderByTopic = {};
for (const topic of ['default', 'dev-docs', 'web-news', 'semantic', 'korean-local']) {
  out.length = 0;
  await program.parseAsync(['node', 'elanous', 'research', `query for ${topic}`, '--topic', topic, '--json']);
  const payload = JSON.parse(out[0]);
  chosenByTopic[topic] = payload.chosen;
  routeOrderByTopic[topic] = payload.route;
}

console.log(JSON.stringify({
  probePayload,
  probeCallsBeforeSearch,
  chosenByTopic,
  routeOrderByTopic,
  roles: SEARCH_OMNI_CRAWL_ROLES,
  selectedEvents: events.filter((e) => e.category === 'search' && e.event === 'provider-selected'),
  probeEvents: events.filter((e) => e.category === 'search.benchmark' && e.event === 'availability-probed'),
  errors: err,
}));
"""
        data = run_bun_eval(script)
        self.assertEqual(data["errors"], [])
        self.assertTrue(data["probePayload"]["probe"])
        # Availability probing ran before any provider .search() call.
        self.assertTrue(all(x.startswith("probe:") for x in data["probeCallsBeforeSearch"]))
        self.assertGreaterEqual(len(data["probeEvents"]), 1)
        # Intent/topic routing inherits omni-crawl roles without fixed provider order.
        self.assertEqual(data["roles"], {
            "default": "firecrawl",
            "webNews": "tavily",
            "devDocs": "firecrawl-dev",
            "semantic": "exa",
            "backup": "brave",
            "lastFallback": "ddg-free",
        })
        self.assertEqual(data["chosenByTopic"], {
            "default": "firecrawl",
            "dev-docs": "firecrawl-dev",
            "web-news": "tavily",
            "semantic": "exa",
            "korean-local": "firecrawl",
        })
        self.assertEqual(len(set(data["chosenByTopic"].values())), 4)
        for route in data["routeOrderByTopic"].values():
            self.assertEqual(route[-1], "ddg-free")
        self.assertEqual(len(data["selectedEvents"]), 5)

    def test_benchmark_5x6_updates_routing_config_and_logs(self):
        with tempfile.TemporaryDirectory(prefix="search-bench-") as tmp:
            root = Path(tmp)
            script = """
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Command } from 'commander';
import { registerResearchCommand } from './src/cli/research-cli.ts';
import { _resetWebSearchProvidersForTests, addWebSearchProvider } from './src/web-search/index.ts';
import {
  DEFAULT_SEARCH_ROUTING_POLICY, SEARCH_BENCHMARK_TOPICS, loadSearchRoutingPolicy, serializeSearchRoutingPolicy,
} from './src/web-search/routing.ts';

const root = process.env.SEARCH_TEST_ROOT;
const policyPath = join(root, 'search-provider-routing.yaml');
writeFileSync(policyPath, serializeSearchRoutingPolicy(DEFAULT_SEARCH_ROUTING_POLICY), 'utf8');
const casesPath = join(root, 'bench-cases.json');
const cases = [
  { id: 'c-mkt', topic: 'market-outlook', query: '2026 HBM4 market outlook', expectedTerms: ['2026', 'hbm4', 'outlook'] },
  { id: 'c-cur', topic: 'current-affairs', query: '한국은행 기준금리 속보', expectedTerms: ['한국은행', '기준금리', '속보'], koreanExpected: true },
  { id: 'c-ir', topic: 'corporate-ir', query: 'Samsung DART earnings IR', expectedTerms: ['samsung', 'dart', 'ir'] },
  { id: 'c-dev', topic: 'dev-docs', query: 'Firecrawl API TypeScript SDK docs', expectedTerms: ['firecrawl', 'api', 'sdk'] },
  { id: 'c-kor', topic: 'korean-local', query: '서울 심야버스 노선 정보', expectedTerms: ['서울', '심야버스', '노선'], koreanExpected: true },
  { id: 'c-aca', topic: 'academic', query: 'transformer retrieval arxiv benchmark', expectedTerms: ['transformer', 'retrieval', 'benchmark'] },
];
writeFileSync(casesPath, JSON.stringify(cases), 'utf8');

const nowMs = Date.parse('2026-12-02T06:00:00.000Z');
const dayMs = 86_400_000;
const callSeq = [];
_resetWebSearchProvidersForTests(false);
const hit = (id, title, snippet, ageDays) => ({
  url: `https://${id}.example.org/doc`,
  title,
  snippet,
  publishedAt: nowMs - ageDays * dayMs,
});
function benchProvider(id, spec) {
  return {
    id,
    displayName: id,
    available: () => true,
    availableAsync: async () => {
      callSeq.push(`probe:${id}`);
      return true;
    },
    search: async (q) => {
      callSeq.push(`search:${id}`);
      const h = spec(q.query);
      return { providerName: id, durationMs: h.ms, hits: h.hits };
    },
  };
}

// Make brave dominate korean-local cleanly, tavily lead market-outlook/current-affairs, firecrawl lead corporate-ir,
// firecrawl-dev lead dev-docs, exa lead academic, and ddg-free remain slower last fallback.
addWebSearchProvider(benchProvider('firecrawl', (q) => q.includes('DART')
  ? { ms: 200, hits: [hit('firecrawl', 'Samsung DART earnings IR filing', 'Official Samsung DART IR report', 1)] }
  : { ms: 1800, hits: [hit('firecrawl', 'generic', 'stub', 300)] }));
addWebSearchProvider(benchProvider('firecrawl-dev', () =>
  ({ ms: 180, hits: [hit('firecrawl-dev', 'Firecrawl API TypeScript SDK', 'Official SDK docs', 5)] })));
addWebSearchProvider(benchProvider('tavily', (q) => (q.includes('HBM4') || q.includes('한국은행'))
  ? { ms: 190, hits: [hit('tavily', '2026 HBM4 outlook 한국은행 기준금리 속보', '2026 HBM4 outlook 한국은행 기준금리 속보', 0.5)] }
  : { ms: 1600, hits: [hit('tavily', 'generic', 'stub', 300)] }));
addWebSearchProvider(benchProvider('exa', (q) => q.includes('transformer')
  ? { ms: 210, hits: [hit('exa', 'Transformer Retrieval Benchmark', 'Peer reviewed transformer retrieval benchmark paper', 10)] }
  : { ms: 1700, hits: [hit('exa', 'generic', 'stub', 300)] }));
addWebSearchProvider(benchProvider('brave', (q) => q.includes('심야버스')
  ? { ms: 150, hits: [hit('brave', '서울 심야버스 노선 시간표', '서울시 교통 심야버스 전체 노선 안내', 1)] }
  : { ms: 1500, hits: [hit('brave', 'generic', 'stub', 300)] }));
addWebSearchProvider(benchProvider('ddg-free', () =>
  ({ ms: 5500, hits: [hit('ddg-free', 'fallback stub', 'generic', 400)] })));

const out = [];
const err = [];
const program = new Command().exitOverride();
registerResearchCommand(program, {
  out: { log: (l) => out.push(l), error: (l) => err.push(l) },
  now: () => nowMs,
  registerLogSink: async () => {},
});

await program.parseAsync([
  'node', 'elanous', 'research', '--benchmark', '--benchmark-cases', casesPath, '--policy', policyPath, '--write-policy', '--json',
]);
const res = JSON.parse(out[0]);
const reloaded = loadSearchRoutingPolicy(policyPath);
console.log(JSON.stringify({
  err,
  firstCall: callSeq[0],
  firstSearchIdx: callSeq.findIndex((s) => s.startsWith('search:')),
  probeCallsCount: callSeq.filter((s) => s.startsWith('probe:')).length,
  topics: SEARCH_BENCHMARK_TOPICS,
  res,
  reloadedRoutes: reloaded.routes,
  reloadedMeta: reloaded.benchmarkMeta,
}));
"""
            data = run_bun_eval(script, {"SEARCH_TEST_ROOT": str(root)})
            self.assertEqual(data["err"], [])
            # Availability probe precedes every benchmark search call.
            self.assertTrue(data["firstCall"].startswith("probe:"))
            self.assertGreaterEqual(data["firstSearchIdx"], data["probeCallsCount"])
            self.assertTrue(data["res"]["wrotePolicy"])
            self.assertTrue(data["res"]["update"]["updated"])
            # 5 providers x 6 topics (=30) + 1 dev-docs firecrawl-dev cell = 31 cells.
            cells = data["res"]["report"]["cells"]
            self.assertEqual(len(cells), 31)
            for cell in cells:
                m = cell["metrics"]
                for key in ("relevance", "recency", "citationValidity", "koreanQuality", "latencyMs", "costUsd", "compositeScore"):
                    self.assertIn(key, m)
            self.assertEqual(data["reloadedMeta"]["source"], "benchmark")
            # Brave won korean-local via benchmark scoring, updating config while keeping ddg-free last.
            self.assertEqual(data["reloadedRoutes"]["korean-local"][0], "brave")
            self.assertEqual(data["reloadedRoutes"]["market-outlook"][0], "tavily")
            self.assertEqual(data["reloadedRoutes"]["corporate-ir"][0], "firecrawl")
            self.assertEqual(data["reloadedRoutes"]["dev-docs"][0], "firecrawl-dev")
            self.assertEqual(data["reloadedRoutes"]["academic"][0], "exa")
            for route in data["reloadedRoutes"].values():
                self.assertEqual(route[-1], "ddg-free")

    def test_provider_unavailable_or_call_failure_records_fallback(self):
        script = """
import { Command } from 'commander';
import { registerResearchCommand } from './src/cli/research-cli.ts';
import { _resetWebSearchProvidersForTests, addWebSearchProvider } from './src/web-search/index.ts';

_resetWebSearchProvidersForTests(false);
addWebSearchProvider({ id: 'firecrawl', displayName: 'firecrawl', available: () => false, search: async () => { throw new Error('must not run'); } });
addWebSearchProvider({ id: 'tavily', displayName: 'tavily', available: () => true, search: async () => { throw new Error('HTTP 503 upstream failure'); } });
addWebSearchProvider({
  id: 'ddg-free',
  displayName: 'ddg-free',
  available: () => true,
  search: async () => ({ providerName: 'ddg-free', durationMs: 25, hits: [{ url: 'https://ddg.example/hit', title: 'ddg ok', snippet: 'fallback ok' }] }),
});

const out = [];
const err = [];
const events = [];
const program = new Command().exitOverride();
registerResearchCommand(program, {
  out: { log: (l) => out.push(l), error: (l) => err.push(l) },
  log: (c, e, d) => events.push({ category: c, event: e, data: d }),
  registerLogSink: async () => {},
});
await program.parseAsync(['node', 'elanous', 'research', 'fallback check', '--topic', 'corporate-ir', '--json']);
const okRes = JSON.parse(out[0]);

// Now inject total unavailability and verify loud SEARCH_ROUTE_EXHAUSTED error + exitCode 1.
_resetWebSearchProvidersForTests(false);
const out2 = [];
const err2 = [];
process.exitCode = 0;
const program2 = new Command().exitOverride();
registerResearchCommand(program2, {
  out: { log: (l) => out2.push(l), error: (l) => err2.push(l) },
  log: (c, e, d) => events.push({ category: c, event: e, data: d }),
  registerLogSink: async () => {},
});
await program2.parseAsync(['node', 'elanous', 'research', 'none available', '--topic', 'dev-docs']);
const exhaustedExitCode = process.exitCode;
process.exitCode = 0;

console.log(JSON.stringify({ okRes, err, err2, exhaustedExitCode, events }));
"""
        data = run_bun_eval(script)
        self.assertEqual(data["err"], [])
        self.assertEqual(data["okRes"]["chosen"], "ddg-free")
        skipped_providers = {s["provider"]: s["reason"] for s in data["okRes"]["selection"]["skipped"]}
        self.assertEqual(skipped_providers["firecrawl"], "credential-missing")
        result_events = [e for e in data["events"] if e["category"] == "research.result"]
        self.assertTrue(any(e["data"].get("engine") == "tavily" and e["data"].get("error") for e in result_events))
        self.assertTrue(any(e["data"].get("engine") == "ddg-free" and e["data"].get("hits") == 1 for e in result_events))
        self.assertEqual(data["exhaustedExitCode"], 1)
        self.assertIn("SEARCH_ROUTE_EXHAUSTED", data["err2"][0])

    def test_benchmark_empty_or_all_failed_preserves_policy_and_logs(self):
        with tempfile.TemporaryDirectory(prefix="search-bench-empty-") as tmp:
            root = Path(tmp)
            script = """
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Command } from 'commander';
import { debug } from './src/debug/log.ts';
import { registerResearchCommand } from './src/cli/research-cli.ts';
import { _resetWebSearchProvidersForTests } from './src/web-search/index.ts';
import { DEFAULT_SEARCH_ROUTING_POLICY, serializeSearchRoutingPolicy } from './src/web-search/routing.ts';

const root = process.env.SEARCH_TEST_ROOT;
const policyPath = join(root, 'routing.yaml');
const casesPath = join(root, 'empty.json');
writeFileSync(policyPath, serializeSearchRoutingPolicy(DEFAULT_SEARCH_ROUTING_POLICY), 'utf8');
const beforeYaml = readFileSync(policyPath, 'utf8');
writeFileSync(casesPath, '[]', 'utf8');

const events = [];
const origLog = debug.log.bind(debug);
debug.log = ((c, e, d) => { events.push({ c, e, d }); return origLog(c, e, d); });

_resetWebSearchProvidersForTests(false);
const out = [];
const err = [];
const program = new Command().exitOverride();
registerResearchCommand(program, {
  out: { log: (l) => out.push(l), error: (l) => err.push(l) },
  registerLogSink: async () => {},
});
await program.parseAsync([
  'node', 'elanous', 'research', '--benchmark', '--benchmark-cases', casesPath, '--policy', policyPath, '--write-policy', '--json',
]);
const afterYaml = readFileSync(policyPath, 'utf8');
console.log(JSON.stringify({
  res: JSON.parse(out[0]),
  err,
  unchanged: beforeYaml === afterYaml,
  skippedEvents: events.filter((ev) => ev.c === 'search.benchmark' && ev.e === 'routing-update-skipped'),
}));
"""
            data = run_bun_eval(script, {"SEARCH_TEST_ROOT": str(root)})
            self.assertEqual(data["err"], [])
            self.assertFalse(data["res"]["wrotePolicy"])
            self.assertFalse(data["res"]["update"]["updated"])
            self.assertEqual(data["res"]["update"]["reason"], "empty-benchmark")
            self.assertTrue(data["unchanged"])
            self.assertGreaterEqual(len(data["skippedEvents"]), 1)

    def test_benchmark_bulk_input_records_execution(self):
        script = """
import { debug } from './src/debug/log.ts';
import { runSearchProviderBenchmark, deriveRoutingPolicyFromBenchmark } from './src/web-search/benchmark.ts';
import { DEFAULT_SEARCH_ROUTING_POLICY, SEARCH_BENCHMARK_TOPICS } from './src/web-search/routing.ts';

const events = [];
debug.log = ((c, e, d) => { events.push({ c, e, d }); });
const nowMs = Date.parse('2026-12-02T06:00:00.000Z');
const providers = ['firecrawl', 'tavily', 'exa', 'brave', 'ddg-free'].map((id) => ({
  id,
  displayName: id,
  available: () => true,
  search: async (q) => ({
    providerName: id,
    durationMs: 20,
    hits: [{ url: `https://${id}.example.org/bulk`, title: q.query, snippet: 'term', publishedAt: nowMs }],
  }),
}));
const bulkCases = [];
for (let i = 0; i < 30; i++) {
  for (const topic of SEARCH_BENCHMARK_TOPICS) {
    bulkCases.push({ id: `bulk-${topic}-${i}`, topic, query: `bulk ${topic} ${i}`, expectedTerms: ['term'] });
  }
}
const report = await runSearchProviderBenchmark(bulkCases, { providers, now: () => nowMs });
const update = deriveRoutingPolicyFromBenchmark(DEFAULT_SEARCH_ROUTING_POLICY, report);
console.log(JSON.stringify({
  totalCases: report.totalCases,
  cellCount: report.cells.length,
  sampleCountsOk: report.cells.every((c) => c.sampleCount === 30 && c.okCount === 30),
  updated: update.updated,
  benchCompleted: events.filter((ev) => ev.c === 'search.benchmark' && ev.e === 'completed'),
}));
"""
        data = run_bun_eval(script)
        self.assertEqual(data["totalCases"], 180)
        self.assertEqual(data["cellCount"], 30)
        self.assertTrue(data["sampleCountsOk"])
        self.assertTrue(data["updated"])
        self.assertEqual(len(data["benchCompleted"]), 1)


if __name__ == "__main__":
    unittest.main()
