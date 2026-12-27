// GRID-RECIPE-FACTS — Thirty public facts are gathered by many bodies, each value with its source and date
import assert from 'node:assert/strict';
import { join } from 'node:path';
import {
  loadFactsTemplate,
  makeFactsChunk,
  runFactsGrid,
  type FactQuery,
  type PublicSource,
} from '../../../kit/grid/facts-recipe.js';
import type { SimWorldScenario } from '../types.js';

const SOURCES: readonly PublicSource[] = [
  { id: 'world-bank-public', perMinute: 5, public: true },
  { id: 'un-data-public', perMinute: 8, public: true },
];

const QUERIES: readonly FactQuery[] = Array.from({ length: 30 }, (_, i) => ({
  id: `FACT-${i + 1}`,
  question: `Public indicator #${i + 1}`,
  sourceId: i % 2 === 0 ? 'world-bank-public' : 'un-data-public',
}));

const EMPTY_IDS = new Set(['FACT-5', 'FACT-15', 'FACT-25']);

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GRID-RECIPE-FACTS',
    title: 'Thirty public facts are gathered by many bodies, each value with its source and date',
    async run(ctx) {
      const startMs = 1_700_000_000_000;
      let nowMs = startMs;
      const stateFile = join(ctx.universeRoot, 'facts-book.json');
      const callsBySource: Record<string, number[]> = {
        'world-bank-public': [],
        'un-data-public': [],
      };

      const template = loadFactsTemplate();
      assert.equal(template.metadata.name, 'facts');
      const chunk = makeFactsChunk({
        batch: 'facts-sim',
        captain: 'captain',
        base: 'a'.repeat(40),
        places: 3,
        tries: 1,
        queries: QUERIES,
        shardSize: 10,
      });
      assert.equal(chunk.envelopes.length, 3);

      const res = await runFactsGrid(
        {
          queries: QUERIES,
          sources: SOURCES,
          bodies: ['body-1', 'body-2', 'body-3'],
          stateFile,
        },
        {
          now: () => nowMs,
          wait: async (ms: number) => { await Promise.resolve(); nowMs += ms; },
          fetchFact: async (_body, query) => {
            callsBySource[query.sourceId]!.push(nowMs);
            if (EMPTY_IDS.has(query.id)) {
              return { value: '', source: `${query.sourceId}/${query.id}`, date: '2026-12-20' };
            }
            return { value: `value-for-${query.id}`, source: `${query.sourceId}/${query.id}`, date: '2026-12-20' };
          },
        },
      );

      assert.equal(res.ok, true, `runFactsGrid failed: ${res.error ?? 'unknown'}`);

      // Done-when 1: Thirty public facts gathered by many bodies
      assert.equal(res.facts.length, 30, 'expected 30 gathered facts');
      const gatherers = new Set(res.facts.map(f => f.gatheredBy));
      assert.ok(gatherers.size >= 2, `expected multiple bodies, got ${gatherers.size}`);

      // Done-when 2 & 3: Each value has a source and a date; an empty one says not found
      for (const fact of res.facts) {
        assert.ok(fact.source.length > 0, `${fact.id} missing source`);
        assert.equal(fact.date, '2026-12-20', `${fact.id} missing expected date`);
        if (EMPTY_IDS.has(fact.id)) {
          assert.equal(fact.value, 'not found', `${fact.id} empty value must say not found`);
          assert.equal(fact.status, 'not-found');
        } else {
          assert.equal(fact.value, `value-for-${fact.id}`);
          assert.equal(fact.status, 'found');
        }
      }

      // Done-when 4: Five percent are read again by another body
      assert.equal(res.rechecks.length, 2, 'expected ceil(30 * 0.05) = 2 rechecks');
      for (const recheck of res.rechecks) {
        assert.equal(recheck.status, 'ok');
        assert.equal(recheck.agrees, true);
        assert.notEqual(recheck.recheckedBy, recheck.gatheredBy, `${recheck.id} must be rechecked by another body`);
      }

      // Done-when 5: Source's limit per minute holds for all bodies together
      for (const [sourceId, cap] of [['world-bank-public', 5], ['un-data-public', 8]] as const) {
        const times = callsBySource[sourceId]!;
        assert.ok(times.length >= 15, `expected at least 15 requests for ${sourceId}`);
        for (let i = 0; i < times.length; i++) {
          const inWindow = times.filter(t => t >= times[i]! && t < times[i]! + 60_000).length;
          assert.ok(inWindow <= cap, `${sourceId} exceeded per-minute limit: ${inWindow} > ${cap}`);
        }
      }

      const totalCalls = callsBySource['world-bank-public']!.length + callsBySource['un-data-public']!.length;
      ctx.recorder.event('simkit.metric', {
        tasks: 30,
        completed: res.facts.length,
        hints: 0,
        calls: totalCalls,
        costUsd: 0,
        timeMs: nowMs - startMs,
      });
      return { ok: true as const };
    },
  },
];
