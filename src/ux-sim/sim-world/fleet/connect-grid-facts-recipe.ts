// CONNECT-GRID-FACTS-RECIPE — Exercise the facts recipe with a synthetic source.
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Command } from 'commander';
import { registerFleetUnion } from '../../../cli/fleet-union-cli.js';
import type { liveUnionImplementation } from '../../../kit/elan-organ/union-impl-live.js';
import { loadFactsTemplate, makeFactsChunk, runFactsGrid, type FactsGridPorts } from '../../../kit/grid/facts-recipe.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CONNECT-GRID-FACTS-RECIPE',
  title: 'Grid facts recipe runs by name and shares source limits',
  async run(ctx) {
    {
    const queries = [
      { id: 'one', question: 'First invented fact?', sourceId: 'invented-source' },
      { id: 'two', question: 'Second invented fact?', sourceId: 'invented-source' },
      { id: 'three', question: 'Third invented fact?', sourceId: 'invented-source' },
    ];
    assert.equal(loadFactsTemplate().metadata.name, 'facts');
    // source: #64862 — three one-query shards exercise the recipe template.
    const chunk = makeFactsChunk({ batch: 'example', captain: 'captain', base: 'a'.repeat(40), places: 3, tries: 1, queries, shardSize: 1 });
    assert.deepEqual(chunk.envelopes.map(e => e.kind), ['facts', 'facts', 'facts']);
    let now = 1700000000000;
    const calls: { body: string; time: number }[] = [];
    // source: 내부 문서 `SIMKIT` — a synthetic source with a two-request cap.
    const result = await runFactsGrid({ queries, sources: [{ id: 'invented-source', public: true, perMinute: 2 }], bodies: ['alpha', 'beta', 'gamma'], stateFile: join(ctx.universeRoot, 'facts.json') }, {
      now: () => now,
      // Yield so already-admitted requests reach the fake source before advancing its clock.
      wait: async ms => { await Promise.resolve(); now += ms; },
      fetchFact: async (body, query) => {
        calls.push({ body, time: now });
        return { value: query.id === 'two' ? '' : `answer-${query.id}`, source: 'invented-source', date: '2026-12-20' };
      },
    });
    assert.equal(result.ok, true);
    assert.deepEqual(result.facts.map(f => [f.id, f.value, f.source, f.date, f.status]), [
      ['one', 'answer-one', 'invented-source', '2026-12-20', 'found'],
      ['two', 'not found', 'invented-source', '2026-12-20', 'not-found'],
      ['three', 'answer-three', 'invented-source', '2026-12-20', 'found'],
    ]);
    assert.equal(new Set(calls.map(c => c.body)).size, 3);
    assert.equal(calls.length, 4);
    // source: #64862 — a source's per-minute limit applies across all bodies.
    for (const call of calls) assert.ok(calls.filter(c => c.time >= call.time && c.time < call.time + 60_000).length <= 2);
    assert.equal(result.rechecks.length, 1);
    assert.equal(result.rechecks[0]?.status, 'ok');
    assert.notEqual(result.rechecks[0]?.gatheredBy, result.rechecks[0]?.recheckedBy);
    ctx.recorder.event('facts-recipe-direct-result', { facts: result.facts, calls, rechecks: result.rechecks });
    }
    // The CLI path is also exercised, independently of the direct recipe run above.
    const path = join(ctx.universeRoot, 'facts-request.json');
    writeFileSync(path, JSON.stringify({ recipe: 'facts', queries: [
      { id: 'a', question: 'What is the first imaginary fact?', sourceId: 'public-test' },
      { id: 'b', question: 'What is the second imaginary fact?', sourceId: 'public-test' },
      { id: 'c', question: 'What is the third imaginary fact?', sourceId: 'public-test' },
    ], sources: [{ id: 'public-test', public: true, perMinute: 2 }], bodies: ['one', 'two'] }));
    let now = Date.parse('2026-01-01T00:00:00Z');
    const calls: number[] = [], output: unknown[] = [];
    const facts: FactsGridPorts = {
      now: () => now, wait: async ms => { now += ms; },
      fetchFact: async (_body, query) => {
        calls.push(now);
        return { value: query.id === 'c' ? null : query.id === 'a' ? 'amber' : 'blue', source: 'imaginary-source', date: '2026-01-01' };
      },
    };
    const ports = { root: () => ctx.universeRoot,
      execute: (() => { throw new Error('unexpected union execution'); }) as typeof liveUnionImplementation,
      print: (value: unknown) => output.push(value), facts };
    const cli = new Command();
    registerFleetUnion(cli.command('fleet'), ports);
    const previousExitCode = process.exitCode;
    try { await cli.parseAsync(['fleet', 'union', 'run', '--file', path], { from: 'user' }); }
    finally { process.exitCode = previousExitCode ?? 0; }
    const result = output[0] as { ok?: boolean; facts?: { value: string; source: string; date: string }[] } | undefined;
    ctx.recorder.event('facts-recipe-result', { result, calls });
    if (!result?.ok || JSON.stringify(result.facts?.map(({ value, source, date }) => ({ value, source, date }))) !== JSON.stringify([
      { value: 'amber', source: 'imaginary-source', date: '2026-01-01' },
      { value: 'blue', source: 'imaginary-source', date: '2026-01-01' },
      { value: 'not found', source: 'imaginary-source', date: '2026-01-01' },
    ])) return simWorldFailure('facts recipe did not return values with source and date', 'named recipe through union run');
    if (JSON.stringify(calls) !== JSON.stringify([1767225600000, 1767225600000, 1767225660000, 1767225660000]))
      return simWorldFailure('source limit was not shared across bodies', 'source requests per minute');
    return { ok: true } as const;
  },
}];
