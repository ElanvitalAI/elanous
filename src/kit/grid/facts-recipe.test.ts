import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  GridSourceRateLimiter,
  loadFactsTemplate,
  makeFactsChunk,
  normalizeFactAnswer,
  runFactsGrid,
  selectRecheckIndices,
  type FactQuery,
  type PublicSource,
} from './facts-recipe.js';

const SOURCES: PublicSource[] = [
  { id: 'world-bank-api', perMinute: 6, public: true },
  { id: 'un-stats-api', perMinute: 10, public: true },
];

function makeQueries(count = 30): FactQuery[] {
  return Array.from({ length: count }, (_, i) => ({
    id: `F-${i + 1}`,
    question: `Public indicator ${i + 1}`,
    sourceId: i % 2 === 0 ? 'world-bank-api' : 'un-stats-api',
  }));
}

function fakeClock(start = 1_700_000_000_000) {
  let nowMs = start;
  return {
    now: () => nowMs,
    wait: async (ms: number) => { nowMs += ms; },
  };
}

test('loadFactsTemplate and makeFactsChunk produce valid union spec and envelopes', () => {
  const tpl = loadFactsTemplate();
  expect(tpl.metadata.name).toBe('facts');
  const chunk = makeFactsChunk({
    batch: 'facts-1',
    captain: 'captain',
    base: 'a'.repeat(40),
    places: 3,
    tries: 1,
    queries: makeQueries(30),
    shardSize: 10,
  });
  expect(chunk.envelopes).toHaveLength(3);
  expect(chunk.envelopes.every(e => e.kind === 'facts' && e.gives === 'data')).toBe(true);
});

test('runFactsGrid gathers 30 facts across many bodies, marks empty as not found, rechecks 5% by another body, and enforces shared per-minute limit', async () => {
  const clock = fakeClock();
  const requestsBySource: Record<string, number[]> = { 'world-bank-api': [], 'un-stats-api': [] };
  const queries = makeQueries(30);

  const res = await runFactsGrid({
    queries,
    sources: SOURCES,
    bodies: ['body-alpha', 'body-beta', 'body-gamma'],
  }, {
    now: clock.now,
    wait: clock.wait,
    fetchFact: async (_body, query) => {
      requestsBySource[query.sourceId]!.push(clock.now());
      const num = Number(query.id.split('-')[1]);
      if (num % 7 === 0) return { value: '', source: `${query.sourceId}/record/${num}`, date: '2026-12-20' };
      return { value: `val-${num}`, source: `${query.sourceId}/record/${num}`, date: '2026-12-20' };
    },
  });

  expect(res.ok).toBe(true);
  expect(res.facts).toHaveLength(30);
  expect(new Set(res.facts.map(f => f.gatheredBy)).size).toBeGreaterThan(1);
  for (const f of res.facts) {
    expect(f.source.length).toBeGreaterThan(0);
    expect(f.date).toBe('2026-12-20');
  }
  const f7 = res.facts.find(f => f.id === 'F-7')!;
  expect(f7.status).toBe('not-found');
  expect(f7.value).toBe('not found');

  expect(res.rechecks.length).toBe(Math.ceil(30 * 0.05));
  for (const r of res.rechecks) {
    expect(r.status).toBe('ok');
    expect(r.agrees).toBe(true);
    expect(r.recheckedBy).not.toBe(r.gatheredBy);
  }

  for (const src of SOURCES) {
    const times = requestsBySource[src.id]!;
    expect(res.rateStats[src.id]!.maxInWindow).toBeLessThanOrEqual(src.perMinute);
    for (let i = 0; i < times.length; i++) {
      const inWindow = times.filter(t => t >= times[i]! && t < times[i]! + 60_000).length;
      expect(inWindow).toBeLessThanOrEqual(src.perMinute);
    }
  }
});

test('failures (missing source, missing date, throw) never become ok or not found', async () => {
  const clock = fakeClock();
  const res = await runFactsGrid({
    queries: makeQueries(4),
    sources: SOURCES,
    bodies: ['body-a', 'body-b'],
  }, {
    now: clock.now,
    wait: clock.wait,
    fetchFact: async (_body, query) => {
      if (query.id === 'F-1') return { value: 'v1', source: '', date: '2026-12-20' };
      if (query.id === 'F-2') return { value: 'v2', source: 'world-bank', date: '' };
      if (query.id === 'F-3') throw new Error('timeout');
      return { value: 'v4', source: 'un-stats', date: '2026-12-20' };
    },
  });
  expect(res.ok).toBe(false);
  expect(res.facts.find(f => f.id === 'F-1')?.status).toBe('failed');
  expect(res.facts.find(f => f.id === 'F-2')?.status).toBe('failed');
  expect(res.facts.find(f => f.id === 'F-3')?.status).toBe('failed');
});

test('stateFile resumes after mid-run failure without re-querying completed facts', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'facts-grid-'));
  try {
    const stateFile = join(dir, 'facts-book.json');
    const clock = fakeClock();
    const calls: string[] = [];
    let failOnce = true;

    const first = await runFactsGrid({
      queries: makeQueries(4),
      sources: SOURCES,
      bodies: ['body-a', 'body-b'],
      stateFile,
    }, {
      now: clock.now,
      wait: clock.wait,
      fetchFact: async (_body, query) => {
        calls.push(query.id);
        if (failOnce && query.id === 'F-3') { failOnce = false; throw new Error('cut mid-run'); }
        return { value: `v-${query.id}`, source: query.sourceId, date: '2026-12-20' };
      },
    });
    expect(first.ok).toBe(false);
    const callsAfterFirst = calls.length;

    const second = await runFactsGrid({
      queries: makeQueries(4),
      sources: SOURCES,
      bodies: ['body-a', 'body-b'],
      stateFile,
    }, {
      now: clock.now,
      wait: clock.wait,
      fetchFact: async (_body, query) => {
        calls.push(query.id);
        return { value: `v-${query.id}`, source: query.sourceId, date: '2026-12-20' };
      },
    });
    expect(second.ok).toBe(true);
    // Only F-3 (and any uncompleted recheck) should be fetched on resume, not F-1/F-2/F-4 again.
    const resumedCalls = calls.slice(callsAfterFirst);
    expect(resumedCalls.filter(id => id === 'F-2' || id === 'F-4')).toHaveLength(0);

    // Running a third time when complete performs zero fetches.
    const beforeThird = calls.length;
    const third = await runFactsGrid({
      queries: makeQueries(4),
      sources: SOURCES,
      bodies: ['body-a', 'body-b'],
      stateFile,
    }, {
      now: clock.now,
      wait: clock.wait,
      fetchFact: async (_body, query) => {
        calls.push(query.id);
        return { value: `v-${query.id}`, source: query.sourceId, date: '2026-12-20' };
      },
    });
    expect(third.ok).toBe(true);
    expect(calls.length).toBe(beforeThird);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('edges: empty queries, single body, non-public source, and selectRecheckIndices', async () => {
  const clock = fakeClock();
  const emptyRes = await runFactsGrid({ queries: [], sources: SOURCES, bodies: ['a', 'b'] }, { now: clock.now, wait: clock.wait, fetchFact: async () => ({}) });
  expect(emptyRes.ok).toBe(false);

  const oneBody = await runFactsGrid({ queries: makeQueries(2), sources: SOURCES, bodies: ['only-one'] }, { now: clock.now, wait: clock.wait, fetchFact: async () => ({}) });
  expect(oneBody.ok).toBe(false);

  const privateSrc = await runFactsGrid({
    queries: [{ id: 'F-1', question: 'q', sourceId: 'internal-db' }],
    sources: [{ id: 'internal-db', perMinute: 5, public: false }],
    bodies: ['a', 'b'],
  }, { now: clock.now, wait: clock.wait, fetchFact: async () => ({}) });
  expect(privateSrc.ok).toBe(false);

  expect(selectRecheckIndices(30, 0.05)).toHaveLength(2);
  expect(selectRecheckIndices(0, 0.05)).toHaveLength(0);
  expect(normalizeFactAnswer({ id: '1', question: 'q', sourceId: 's' }, { value: null, source: 's', date: '2026-12-20' }, 'b').value).toBe('not found');

  const limiter = new GridSourceRateLimiter([{ id: 'pub', perMinute: 2, public: true }], clock);
  await Promise.all([limiter.acquire('pub'), limiter.acquire('pub'), limiter.acquire('pub')]);
  expect(limiter.stats().pub!.maxInWindow).toBe(2);
  expect(limiter.stats().pub!.requests).toBe(3);
});
