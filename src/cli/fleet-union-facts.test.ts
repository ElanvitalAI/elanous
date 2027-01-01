import { test, expect } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Command } from 'commander';
import { registerFleetUnion } from './fleet-union-cli.js';
import type { liveUnionImplementation } from '../kit/elan-organ/union-impl-live.js';
import type { FactsGridPorts } from '../kit/grid/facts-recipe.js';

test('union run resolves the facts recipe and shares the source limit across bodies', async () => {
  const root = mkdtempSync(join(tmpdir(), 'grid-facts-cli-'));
  try {
    const file = join(root, 'request.json');
    writeFileSync(file, JSON.stringify({ recipe: 'facts', queries: [
      { id: 'a', question: 'First?', sourceId: 'public-test' },
      { id: 'b', question: 'Second?', sourceId: 'public-test' },
      { id: 'c', question: 'Third?', sourceId: 'public-test' },
    ], sources: [{ id: 'public-test', public: true, perMinute: 2 }], bodies: ['one', 'two'] }));
    let now = Date.parse('2026-01-01T00:00:00Z');
    const calls: number[] = [], output: unknown[] = [];
    const fleet = new Command();
    const facts: FactsGridPorts = { now: () => now, wait: async ms => { now += ms; }, fetchFact: async (_body, query) => {
      calls.push(now);
      return { value: query.id === 'c' ? null : query.id === 'a' ? 'amber' : 'blue', source: 'imaginary-source', date: '2026-01-01' };
    } };
    const ports = {
      root: () => root, execute: (() => { throw new Error('not called'); }) as typeof liveUnionImplementation,
      print: (value: unknown) => output.push(value), facts,
    };
    registerFleetUnion(fleet, ports);
    const previousExitCode = process.exitCode;
    try { await fleet.parseAsync(['union', 'run', '--file', file], { from: 'user' }); }
    finally { process.exitCode = previousExitCode ?? 0; }
    const result = output[0] as { ok: boolean; facts: { value: string; source: string; date: string }[] };
    expect(result.ok).toBe(true);
    expect(result.facts.map(({ value, source, date }) => ({ value, source, date }))).toEqual([
      { value: 'amber', source: 'imaginary-source', date: '2026-01-01' },
      { value: 'blue', source: 'imaginary-source', date: '2026-01-01' },
      { value: 'not found', source: 'imaginary-source', date: '2026-01-01' },
    ]);
    expect(calls).toEqual([1767225600000, 1767225600000, 1767225660000, 1767225660000]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
