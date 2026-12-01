// MKT-EVENT-ENVELOPE (0.4.13 P1 · MARKET-EVENT-GRAPH.md §4·§6·§9) — 2022 scene ingestion E4 tests:
//   - Zero sourceless rows stored in SignalPool (fail-closed rejection)
//   - Duplicate reports fold into the same cluster_id (both embedding cosine and Jaccard fallback)
//   - Deterministic entity linking via linkEntities(kgDb, text) -> entities.length >= 1
//   - Zero new SQLite ledgers/tables (stored directly on SignalPool `signals` table)
//   - Deterministic replay produces byte-identical envelopes and cluster ids
import { describe, expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openKgDb, upsertNode } from './kg-store.js';
import type { EmbedFn } from './knowledge.js';
import {
  ingestMarketEvent,
  ingestMarketEventBatch,
  listEventClusters,
  MARKET_EVENT_ENVELOPE_SCHEMA,
  parseStoredEventEnvelope,
  type MarketEventEnvelopeInput,
  type MarketEventRefusalCode,
} from './market-event-envelope.js';
import { SignalPool } from './signal-pool.js';

function seed2022Kg(): Database {
  const db = openKgDb(':memory:');
  const ts = '2022-01-01T00:00:00Z';
  upsertNode(db, { id: 'macro:WTI', kind: 'macro', market: 'GLOBAL', name: 'WTI', aliases: ['원유', 'crude oil', 'Brent', '유가'], firstSeen: ts, lastSeen: ts });
  upsertNode(db, { id: 'macro:FOMC', kind: 'macro', market: 'US', name: 'FOMC', aliases: ['연준', 'Fed', 'Federal Reserve'], firstSeen: ts, lastSeen: ts });
  upsertNode(db, { id: 'macro:USDKRW', kind: 'macro', market: 'KR', name: 'USDKRW', aliases: ['원달러', '원화', 'KRW'], firstSeen: ts, lastSeen: ts });
  upsertNode(db, { id: 'company:003490', kind: 'company', market: 'KR', name: '대한항공', aliases: ['Korean Air', '003490'], firstSeen: ts, lastSeen: ts });
  upsertNode(db, { id: 'company:096770', kind: 'company', market: 'KR', name: 'SK이노베이션', aliases: ['SK Innovation', '096770'], firstSeen: ts, lastSeen: ts });
  upsertNode(db, { id: 'company:005930', kind: 'company', market: 'KR', name: '삼성전자', aliases: ['Samsung Electronics', '005930'], firstSeen: ts, lastSeen: ts });
  return db;
}

/** Deterministic offline embedding stub mapping 2022 energy-shock vs Fed-75bp narratives into orthogonal subspaces. */
const scene2022Embed: EmbedFn = async (text) => {
  const lower = text.toLowerCase();
  const energy = /wti|crude oil|원유|유가|korean air|대한항공|sk innovation|sk이노베이션/u.test(lower) ? 1 : 0;
  const fed = /fomc|fed|연준|75bp|usdkrw|원달러|원화|삼성전자|samsung/u.test(lower) ? 1 : 0;
  const vector = energy && !fed
    ? new Float32Array([0.99, 0.05, 0.0])
    : fed && !energy
      ? new Float32Array([0.05, 0.99, 0.0])
      : new Float32Array([0.0, 0.0, 1.0]);
  return { vector, model: 'test-sim' };
};

const SCENE_2022_EVENTS: readonly MarketEventEnvelopeInput[] = [
  // Invalid sourceless events (MUST be refused; 0 rows written to SignalPool)
  {
    id: 'bad-no-source',
    observed_at: '2022-02-24T06:00:00Z',
    occurred_at: '2022-02-24T05:30:00Z',
    class: 'geopolitical',
    text: 'WTI crude oil jumps above 100 dollars on conflict rumor without source',
  },
  {
    id: 'bad-no-fetched-at',
    observed_at: '2022-06-15T18:05:00Z',
    occurred_at: '2022-06-15T18:00:00Z',
    source: { kind: 'news', url: 'https://example.invalid/fed-75bp', ref: 'wire-a', fetched_at: '2022-06-15 18:05:00' },
    class: 'policy',
    text: 'FOMC hikes 75bp pushing USDKRW higher',
  },
  // 2022-02 Russia-Ukraine energy shock — 3 duplicate reports across wires & KR/EN
  {
    id: 'evt-2022-energy-1',
    observed_at: '2022-02-24T06:10:00Z',
    occurred_at: '2022-02-24T05:45:00Z',
    source: { kind: 'news', url: 'https://news.example.invalid/2022/02/wti-surge-1', ref: 'reuters-energy', fetched_at: '2022-02-24T06:10:00Z' },
    class: 'geopolitical',
    headline: 'WTI crude oil surges above $100 on Eastern Europe escalation',
    text: 'WTI crude oil jumps 8% as shipping insurance climbs; Korean Air fuel costs rise while SK Innovation refining margins widen.',
    severity: 'S4',
    confidence: 0.95,
  },
  {
    id: 'evt-2022-energy-2',
    observed_at: '2022-02-24T06:14:00Z',
    occurred_at: '2022-02-24T05:46:00Z',
    source: { kind: 'news', url: 'https://news.example.invalid/2022/02/wti-surge-2', ref: 'bloomberg-energy', fetched_at: '2022-02-24T06:14:00Z' },
    class: 'geopolitical',
    headline: 'Crude oil tops $100 as conflict escalates',
    text: 'WTI crude oil rallies past $100 per barrel; Korean Air faces higher jet fuel cost and SK Innovation benefits from refining spreads.',
    severity: 'S4',
    confidence: 0.92,
  },
  {
    id: 'evt-2022-energy-3-ko',
    observed_at: '2022-02-24T06:20:00Z',
    occurred_at: '2022-02-24T05:46:00Z',
    source: { kind: 'news', url: 'https://news.example.invalid/2022/02/wti-surge-ko', ref: 'kr-wire-energy', fetched_at: '2022-02-24T06:20:00Z' },
    class: 'geopolitical',
    headline: '지정학 확전으로 원유 급등 100달러 돌파',
    text: '원유 유가 급등에 대한항공 연료비 부담 확대 및 SK이노베이션 정제마진 강세.',
    severity: 'S3',
    confidence: 0.9,
  },
  // 2022-06 Fed 75bp giant step — 2 duplicate reports with expected/actual/surprise
  {
    id: 'evt-2022-fomc-1',
    observed_at: '2022-06-15T18:01:00Z',
    occurred_at: '2022-06-15T18:00:00Z',
    source: { kind: 'disclosure', url: 'https://fed.example.invalid/2022/06/fomc-statement', ref: 'fomc-release', fetched_at: '2022-06-15T18:01:00Z' },
    class: 'macro-print',
    headline: 'FOMC raises federal funds rate by 75bp',
    text: 'Federal Reserve delivers 75bp hike above 50bp consensus; USDKRW spikes past 1290 pressuring Samsung Electronics.',
    expected: 0.5,
    actual: 0.75,
    severity: 'S4',
    confidence: 0.99,
  },
  {
    id: 'evt-2022-fomc-2-ko',
    observed_at: '2022-06-15T18:06:00Z',
    occurred_at: '2022-06-15T18:00:00Z',
    source: { kind: 'news', url: 'https://news.example.invalid/2022/06/fomc-75bp-ko', ref: 'kr-macro-wire', fetched_at: '2022-06-15T18:06:00Z' },
    class: 'macro-print',
    headline: '연준 FOMC 75bp 자이언트 스텝 단행',
    text: '연준 75bp 금리 인상으로 원달러 환율 급등하며 삼성전자 외국인 수급 경계.',
    expected: 0.5,
    actual: 0.75,
    severity: 'S4',
    confidence: 0.95,
  },
];

describe('MKT-EVENT-ENVELOPE: event@1 on SignalPool (zero new ledgers)', () => {
  test('refuses any event missing valid source{kind, url, ref, fetched_at} with zero rows written', async () => {
    const pool = new SignalPool({ path: ':memory:' });
    const kgDb = seed2022Kg();
    try {
      const badCases: Array<[MarketEventEnvelopeInput, MarketEventRefusalCode]> = [
        [
          { observed_at: '2022-02-24T06:00:00Z', occurred_at: '2022-02-24T05:45:00Z', class: 'geopolitical', text: 'WTI spike' },
          'missing-source',
        ],
        [
          {
            observed_at: '2022-02-24T06:00:00Z', occurred_at: '2022-02-24T05:45:00Z', class: 'geopolitical', text: 'WTI spike',
            source: { kind: 'news', url: 'ftp://bad.example.invalid/file', ref: 'wire', fetched_at: '2022-02-24T06:00:00Z' },
          },
          'invalid-source-url',
        ],
        [
          {
            observed_at: '2022-02-24T06:00:00Z', occurred_at: '2022-02-24T05:45:00Z', class: 'geopolitical', text: 'WTI spike',
            source: { kind: 'news', url: 'https://news.example.invalid/1', ref: '   ', fetched_at: '2022-02-24T06:00:00Z' },
          },
          'missing-source-ref',
        ],
        [
          {
            observed_at: '2022-02-24T06:00:00Z', occurred_at: '2022-02-24T05:45:00Z', class: 'geopolitical', text: 'WTI spike',
            source: { kind: 'news', url: 'https://news.example.invalid/1', ref: 'wire', fetched_at: '2022-02-24 06:00:00' },
          },
          'invalid-source-fetched-at',
        ],
        [
          {
            observed_at: '2022-02-24T06:00:00Z', occurred_at: '2022-02-24T05:45:00Z', class: 'unknown-class', text: 'WTI spike',
            source: { kind: 'news', url: 'https://news.example.invalid/1', ref: 'wire', fetched_at: '2022-02-24T06:00:00Z' },
          },
          'invalid-class',
        ],
      ];

      for (const [input, expectedCode] of badCases) {
        const res = await ingestMarketEvent(input, { pool, kgDb, embed: scene2022Embed });
        expect(res.ok).toBe(false);
        if (!res.ok) expect(res.code).toBe(expectedCode);
      }
      expect(pool.count()).toBe(0);
    } finally {
      pool.close();
      kgDb.close();
    }
  });

  test('2022 scene batch: 0 sourceless rows, duplicate clusters fold cleanly (5 -> 2), entities >= 1, zero new SQLite tables, deterministic replay', async () => {
    const runOnce = async () => {
      const pool = new SignalPool({ path: ':memory:' });
      const kgDb = seed2022Kg();
      try {
        const summary = await ingestMarketEventBatch(SCENE_2022_EVENTS, { pool, kgDb, embed: scene2022Embed });
        const tables = ((pool as unknown as { db: Database }).db
          .query(`SELECT name FROM sqlite_master WHERE type='table' ORDER BY name`)
          .all() as Array<{ name: string }>)
          .map((row) => row.name);
        const storedSignals = pool.listByEnvelopeSchema(MARKET_EVENT_ENVELOPE_SCHEMA);
        const storedEnvelopes = storedSignals.map(parseStoredEventEnvelope);
        return {
          summary,
          tables,
          count: pool.count(),
          storedSignals,
          storedEnvelopes,
          clusterCounts: summary.clusters.map((c) => [c.representative_id, c.member_count, pool.dedupGroupCount(c.cluster_id)]),
        };
      } finally {
        pool.close();
        kgDb.close();
      }
    };

    const first = await runOnce();
    const second = await runOnce();

    // Zero new tables/ledgers: SignalPool retains only `signals`
    expect(first.tables).toEqual(['signals']);

    // 2 sourceless refused -> 0 sourceless rows stored; 5 valid stored
    expect(first.summary.total).toBe(7);
    expect(first.summary.refused).toBe(2);
    expect(first.summary.accepted).toBe(5);
    expect(first.summary.inserted).toBe(5);
    expect(first.summary.folded).toBe(3); // 2 energy duplicates + 1 FOMC duplicate
    expect(first.count).toBe(5);

    // Every stored row has valid source URL, event@1 schema, and deterministic linked entities
    expect(first.storedSignals.map((sig) => ({
      id: sig.eventId,
      schema: sig.envelopeSchema,
      https: sig.evidenceUrl?.startsWith('https://'),
      entities: sig.entities,
    }))).toEqual([
      { id: 'evt-2022-energy-1', schema: 'event@1', https: true, entities: ['company:003490', 'company:096770', 'macro:WTI'] },
      { id: 'evt-2022-energy-2', schema: 'event@1', https: true, entities: ['company:003490', 'company:096770', 'macro:WTI'] },
      { id: 'evt-2022-energy-3-ko', schema: 'event@1', https: true, entities: ['company:003490', 'company:096770', 'macro:WTI'] },
      { id: 'evt-2022-fomc-1', schema: 'event@1', https: true, entities: ['company:005930', 'macro:FOMC', 'macro:USDKRW'] },
      { id: 'evt-2022-fomc-2-ko', schema: 'event@1', https: true, entities: ['company:005930', 'macro:FOMC', 'macro:USDKRW'] },
    ]);

    // 5 valid 2022 events fold into exactly 2 clusters (3 energy shock + 2 FOMC 75bp)
    expect(first.summary.clusters.length).toBe(2);
    expect(first.clusterCounts).toEqual([
      ['evt-2022-energy-1', 3, 3],
      ['evt-2022-fomc-1', 2, 2],
    ]);

    const [energyCluster, fomcCluster] = first.summary.clusters;
    expect(energyCluster?.class).toBe('geopolitical');
    expect(energyCluster?.entities).toEqual(['company:003490', 'company:096770', 'macro:WTI']);
    expect(energyCluster?.max_novelty).toBe(1);
    expect(fomcCluster?.class).toBe('macro-print');
    expect(fomcCluster?.entities).toEqual(['company:005930', 'macro:FOMC', 'macro:USDKRW']);
    expect(fomcCluster?.max_novelty).toBe(0.8992);

    // Surprise auto-derived on FOMC 75bp vs 50bp consensus
    const fomcEnv = first.storedEnvelopes.find((env) => env?.id === 'evt-2022-fomc-1');
    expect(fomcEnv).toMatchObject({
      schema: 'event@1',
      class: 'macro-print',
      expected: 0.5,
      actual: 0.75,
      surprise: 0.25,
      entities: ['company:005930', 'macro:FOMC', 'macro:USDKRW'],
    });

    // Deterministic replay: identical envelopes and clusters across fresh runs
    expect(second.storedEnvelopes).toEqual(first.storedEnvelopes);
    expect(second.summary.clusters).toEqual(first.summary.clusters);
  });

  test('Jaccard fallback folds near-duplicate reports without an embedding function and preserves idempotency + legacy DB migration', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'mkt-event-envelope-legacy-'));
    const dbPath = join(dir, 'signal_pool.db');
    const kgDb = seed2022Kg();
    try {
      // Simulate legacy SignalPool DB created before event@1 columns existed
      const legacy = new Database(dbPath);
      legacy.run(`CREATE TABLE signals (
        event_id TEXT PRIMARY KEY, source TEXT NOT NULL, asset TEXT,
        observed_at TEXT NOT NULL, collected_at TEXT NOT NULL, origin TEXT NOT NULL,
        evidence_url TEXT, trust REAL NOT NULL DEFAULT 1.0, severity TEXT,
        severity_reason TEXT, ttl_ms INTEGER, dedup_group TEXT, proposed_action TEXT,
        raw TEXT NOT NULL
      )`);
      legacy.run(
        `INSERT INTO signals (event_id, source, observed_at, collected_at, origin, trust, raw)
         VALUES ('legacy-1', 'community', '2022-01-01T00:00:00Z', '2022-01-01T00:01:00Z', 'board', 1.0, 'legacy row')`,
      );
      legacy.close();

      const pool = new SignalPool({ path: dbPath });
      try {
        const first = await ingestMarketEvent(
          {
            id: 'jac-1',
            observed_at: '2022-02-24T06:10:00Z',
            occurred_at: '2022-02-24T05:45:00Z',
            source: { kind: 'news', url: 'https://news.example.invalid/j1', ref: 'wire-1', fetched_at: '2022-02-24T06:10:00Z' },
            class: 'geopolitical',
            text: 'WTI crude oil surges past 100 dollars hitting Korean Air fuel cost and SK Innovation refining margin',
          },
          { pool, kgDb },
        );
        const dup = await ingestMarketEvent(
          {
            id: 'jac-2',
            observed_at: '2022-02-24T06:12:00Z',
            occurred_at: '2022-02-24T05:46:00Z',
            source: { kind: 'news', url: 'https://news.example.invalid/j2', ref: 'wire-2', fetched_at: '2022-02-24T06:12:00Z' },
            class: 'geopolitical',
            text: 'WTI crude oil surges past 100 dollars hitting Korean Air fuel cost and SK Innovation refining margin today',
          },
          { pool, kgDb },
        );
        const replay = await ingestMarketEvent(
          {
            id: 'jac-1',
            observed_at: '2022-02-24T06:10:00Z',
            occurred_at: '2022-02-24T05:45:00Z',
            source: { kind: 'news', url: 'https://news.example.invalid/j1', ref: 'wire-1', fetched_at: '2022-02-24T06:10:00Z' },
            class: 'geopolitical',
            text: 'WTI crude oil surges past 100 dollars hitting Korean Air fuel cost and SK Innovation refining margin',
          },
          { pool, kgDb },
        );

        expect(first.ok && dup.ok && replay.ok).toBe(true);
        if (first.ok && dup.ok && replay.ok) {
          expect(first.method).toBe('jaccard');
          expect(first.folded).toBe(false);
          expect(dup.method).toBe('jaccard');
          expect(dup.folded).toBe(true);
          expect(dup.envelope.cluster_id).toBe(first.envelope.cluster_id);
          expect(dup.envelope.novelty).toBe(0.0556);
          expect(replay.inserted).toBe(false);
        }
        // Legacy row preserved + 2 new event@1 rows = 3 total; 1 folded cluster
        expect(pool.count()).toBe(3);
        expect(pool.getSignal('legacy-1')?.raw).toBe('legacy row');
        expect(listEventClusters(pool).length).toBe(1);
        expect(listEventClusters(pool)[0]?.member_count).toBe(2);
      } finally {
        pool.close();
      }
    } finally {
      kgDb.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
