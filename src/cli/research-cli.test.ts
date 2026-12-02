import { afterEach, expect, test } from 'bun:test';
import { Command } from 'commander';
import { registerResearchCommand } from './research-cli.js';
import { _resetWebSearchProvidersForTests, addWebSearchProvider, type WebSearchProvider } from '../web-search/index.js';
import { resetLiveDetailCacheForTesting, writeLiveDetail, liveDetailPath, readLiveDetail } from '../live/detail-switch.js';
import { DEFAULT_SEARCH_ROUTING_POLICY, serializeSearchRoutingPolicy } from '../web-search/routing.js';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dirs: string[] = [];
afterEach(() => {
  _resetWebSearchProvidersForTests();
  resetLiveDetailCacheForTesting();
  for (const dir of dirs.splice(0)) rmSync(dir, { force: true, recursive: true });
  process.exitCode = 0;
});

function provider(id: string, calls: Array<{ id: string; query: string; limit?: number }>, error?: string): WebSearchProvider {
  return {
    id, displayName: id, available: () => true,
    search: async q => {
      calls.push({ id, query: q.query, limit: q.limit });
      if (error) throw new Error(error);
      return { providerName: id, durationMs: 1, hits: [{ url: `https://${id}.example/a`, title: `${id} title`, snippet: `${id} excerpt` }] };
    },
  };
}

function cli(maxDetailOn: () => boolean) {
  const output: string[] = [];
  const errors: string[] = [];
  const events: Array<{ category: string; event: string; data: any }> = [];
  const registeredSurfaces: string[] = [];
  const command = new Command().exitOverride();
  registerResearchCommand(command, {
    out: { log: line => output.push(line), error: line => errors.push(line) },
    maxDetailOn,
    registerLogSink: async surface => { registeredSurfaces.push(surface); },
    log: (category, event, data) => { events.push({ category, event, data }); },
  });
  return {
    output, errors, events, registeredSurfaces,
    run: (...args: string[]) => command.parseAsync(['node', 'elanous', 'research', ...args]),
  };
}

test('registry fan-out, --engines, --limit and human / JSON rendering', async () => {
  _resetWebSearchProvidersForTests(false);
  const calls: Array<{ id: string; query: string; limit?: number }> = [];
  addWebSearchProvider(provider('exa', calls));
  addWebSearchProvider(provider('firecrawl', calls));
  const c = cli(() => false);
  await c.run('hello', 'world', '--engines', 'FIRECRAWL', '--limit', '3');
  expect(c.registeredSurfaces).toEqual(['research']);
  expect(calls).toEqual([{ id: 'firecrawl', query: 'hello world', limit: 3 }]);
  expect(c.output[0]).toContain('[firecrawl title](https://firecrawl.example/a)');
  await c.run('second', '--json');
  expect(calls.slice(1).map(v => v.id)).toEqual(['exa']);
  expect(JSON.parse(c.output[1]!)).toMatchObject({ query: 'second', metadata: { totalHits: 1, perEngine: { exa: { hits: 1 } } } });
  expect(c.events.filter(e => e.category === 'research.query').map(e => e.data.engine)).toEqual(['firecrawl', 'exa', 'firecrawl']);
  expect(c.events.filter(e => e.category === 'research.result').map(e => e.data.engine)).toEqual(['firecrawl', 'exa']);
  expect(c.events.some(e => e.category === 'research.source')).toBe(false);
});

test('Firecrawl-only HBM4 mock stores five injected hits and 949ms in the research result event (plumbing only)', async () => {
  _resetWebSearchProvidersForTests(false);
  let now = 0;
  const originalNow = Date.now;
  Date.now = () => now;
  addWebSearchProvider({
    id: 'firecrawl', displayName: 'Firecrawl', available: () => true,
    search: async () => {
      now = 949;
      return {
        providerName: 'firecrawl', durationMs: 949,
        hits: Array.from({ length: 5 }, (_, index) => ({
          url: `https://example.test/hbm4/${index + 1}`, title: `HBM4 source ${index + 1}`, snippet: 'HBM4 evidence',
        })),
      };
    },
  });
  try {
    const c = cli(() => false);
    await c.run('HBM4', '--engines', 'firecrawl', '--json');
    expect(JSON.parse(c.output[0]!).metadata).toMatchObject({
      totalHits: 5, perEngine: { firecrawl: { hits: 5, durationMs: 949 } },
    });
    expect(c.events.find(event => event.category === 'research.result')?.data).toMatchObject({
      engine: 'firecrawl', hits: 5, durationMs: 949,
    });
  } finally {
    Date.now = originalNow;
  }
});

test('MAX-only per-source events use the live detail switch; summaries remain outside MAX', async () => {
  _resetWebSearchProvidersForTests(false);
  const calls: Array<{ id: string; query: string; limit?: number }> = [];
  addWebSearchProvider(provider('exa', calls));
  const dir = mkdtempSync(join(tmpdir(), 'research-cli-'));
  dirs.push(dir);
  const path = liveDetailPath(dir);
  const c = cli(() => readLiveDetail({ path }) !== null);
  await c.run('before');
  expect(c.events.map(e => e.category)).toEqual(['research.query', 'research.result']);
  writeLiveDetail({ ttlMin: 1 }, { path });
  await c.run('during', '--json');
  expect(c.events.filter(e => e.category === 'research.source').map(e => e.data)).toEqual([
    { url: 'https://exa.example/a', title: 'exa title', engine: 'exa', dedup: false },
  ]);
  writeLiveDetail({ ttlMin: 0 }, { path });
  await c.run('after');
  expect(c.events.filter(e => e.category === 'research.source')).toHaveLength(1);
  expect(c.events.filter(e => e.category === 'research.result')).toHaveLength(3);
});

test('MAX source events flag duplicate URLs across providers', async () => {
  _resetWebSearchProvidersForTests(false);
  const calls: Array<{ id: string; query: string; limit?: number }> = [];
  addWebSearchProvider({ ...provider('firecrawl', calls), search: async q => {
    calls.push({ id: 'firecrawl', query: q.query, limit: q.limit });
    return { providerName: 'firecrawl', durationMs: 1, hits: [
      { url: 'https://firecrawl.example/a', title: 'first hit', snippet: '' },
      { url: 'https://firecrawl.example/a', title: 'duplicate hit', snippet: '' },
    ] };
  } });
  const c = cli(() => true);
  await c.run('topic', '--engines', 'firecrawl');
  expect(c.events.filter(e => e.category === 'research.source').map(e => e.data.dedup)).toEqual([false, true]);
});

test('provider failures stay visible in result events without failing other engines', async () => {
  _resetWebSearchProvidersForTests(false);
  const calls: Array<{ id: string; query: string; limit?: number }> = [];
  addWebSearchProvider(provider('exa', calls, 'rate limited'));
  addWebSearchProvider(provider('firecrawl', calls));
  const c = cli(() => false);
  await c.run('test', '--json');
  expect(JSON.parse(c.output[0]!).metadata).toMatchObject({ totalHits: 1, perEngine: { exa: { hits: 0, error: 'rate limited' }, firecrawl: { hits: 1 } } });
  expect(c.events.filter(e => e.category === 'research.result').map(e => e.data.hits).sort()).toEqual([0, 1]);
});

test('invalid engine and limit do not dispatch; unavailable registry reports zero hits', async () => {
  _resetWebSearchProvidersForTests(false);
  const c = cli(() => false);
  await c.run('topic', '--engines', 'not-registered');
  expect(process.exitCode).toBe(2);
  expect(c.errors[0]).toContain('not-registered');
  process.exitCode = 0;
  await c.run('topic', '--limit', '0');
  expect(process.exitCode).toBe(2);
  process.exitCode = 0;
  expect(c.registeredSurfaces).toEqual([]);
  await c.run('topic', '--json');
  expect(JSON.parse(c.output[0]!).metadata.totalHits).toBe(0);
  expect(c.events.filter(e => e.category === 'research.result')).toHaveLength(1);
});

test('research --probe checks availability before searching and emits availability-probed', async () => {
  _resetWebSearchProvidersForTests(false);
  const calls: Array<{ id: string; query: string; limit?: number }> = [];
  addWebSearchProvider(provider('firecrawl', calls));
  addWebSearchProvider({ id: 'tavily', displayName: 'tavily', available: () => false, search: async () => { throw new Error('must not run'); } });
  const c = cli(() => false);
  await c.run('--probe', '--json');
  expect(calls).toEqual([]);
  const parsed = JSON.parse(c.output[0]!);
  expect(parsed.probe).toBe(true);
  expect(parsed.availability.find((a: any) => a.provider === 'firecrawl')).toMatchObject({ provider: 'firecrawl', available: true });
  expect(parsed.availability.find((a: any) => a.provider === 'tavily')).toMatchObject({ provider: 'tavily', available: false, reason: 'credential-missing' });
  expect(c.events.some(e => e.category === 'search.benchmark' && e.event === 'availability-probed')).toBe(true);
});

test('research --topic routes by intent without fixed order, falls back to ddg-free last, and fails loudly when exhausted', async () => {
  _resetWebSearchProvidersForTests(false);
  const calls: Array<{ id: string; query: string; limit?: number }> = [];
  addWebSearchProvider(provider('firecrawl-dev', calls));
  addWebSearchProvider(provider('firecrawl', calls));
  addWebSearchProvider(provider('tavily', calls));
  addWebSearchProvider(provider('exa', calls));
  addWebSearchProvider(provider('brave', calls));
  addWebSearchProvider(provider('ddg-free', calls));
  const c = cli(() => false);
  await c.run('TypeScript SDK docs', '--topic', 'dev-docs', '--json');
  expect(calls.map(x => x.id)).toEqual(['firecrawl-dev']);
  await c.run('today news', '--topic', 'web-news', '--json');
  expect(calls.slice(1).map(x => x.id)).toEqual(['tavily']);
  expect(c.events.filter(e => e.category === 'search' && e.event === 'provider-selected')).toHaveLength(2);

  // Failing primary cascades cleanly down to ddg-free last fallback.
  _resetWebSearchProvidersForTests(false);
  const cascadeCalls: Array<{ id: string; query: string; limit?: number }> = [];
  addWebSearchProvider(provider('firecrawl', cascadeCalls, 'upstream down'));
  addWebSearchProvider(provider('ddg-free', cascadeCalls));
  const c2 = cli(() => false);
  await c2.run('Samsung IR filing', '--topic', 'corporate-ir', '--json');
  expect(cascadeCalls.map(x => x.id)).toEqual(['firecrawl', 'ddg-free']);

  // Exhausted route exits non-zero loudly.
  _resetWebSearchProvidersForTests(false);
  const c3 = cli(() => false);
  await c3.run('empty test', '--topic', 'academic');
  expect(process.exitCode).toBe(1);
  expect(c3.errors[0]).toContain('SEARCH_ROUTE_EXHAUSTED');

  // Combining --topic and --engines fails closed (exit 2) before probing or searching.
  process.exitCode = 0;
  const cConflict = cli(() => false);
  await cConflict.run('conflict test', '--topic', 'dev-docs', '--engines', 'firecrawl');
  expect(process.exitCode).toBe(2);
  expect(cConflict.errors[0]).toContain('--topic');
  expect(cConflict.registeredSurfaces).toEqual([]);
});

test('research --benchmark updates --policy YAML when measurements exist and stays fail-closed on empty cases', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'research-cli-bench-'));
  dirs.push(dir);
  const policyPath = join(dir, 'routing.yaml');
  writeFileSync(policyPath, serializeSearchRoutingPolicy(DEFAULT_SEARCH_ROUTING_POLICY), 'utf8');
  const beforeText = readFileSync(policyPath, 'utf8');

  const emptyCasesPath = join(dir, 'empty-cases.json');
  writeFileSync(emptyCasesPath, '[]', 'utf8');
  _resetWebSearchProvidersForTests(false);
  const cEmpty = cli(() => false);
  await cEmpty.run('--benchmark', '--benchmark-cases', emptyCasesPath, '--policy', policyPath, '--write-policy', '--json');
  const emptyParsed = JSON.parse(cEmpty.output[0]!);
  expect(emptyParsed.wrotePolicy).toBe(false);
  expect(emptyParsed.update.updated).toBe(false);
  expect(readFileSync(policyPath, 'utf8')).toBe(beforeText);

  _resetWebSearchProvidersForTests(false);
  const calls: Array<{ id: string; query: string; limit?: number }> = [];
  addWebSearchProvider(provider('brave', calls));
  addWebSearchProvider(provider('ddg-free', calls));
  const cOk = cli(() => false);
  await cOk.run('--benchmark', '--policy', policyPath, '--write-policy', '--json');
  const okParsed = JSON.parse(cOk.output[0]!);
  expect(okParsed.wrotePolicy).toBe(true);
  expect(okParsed.update.updated).toBe(true);
  expect(okParsed.update.benchmarkMeta.source).toBe('benchmark');
  expect(readFileSync(policyPath, 'utf8')).toContain('source: benchmark');
});
