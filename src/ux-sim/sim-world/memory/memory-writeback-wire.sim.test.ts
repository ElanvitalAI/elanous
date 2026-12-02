// MEMORY-WRITEBACK-WIRE (MEMORY-CONTRACT E-3) — runs memory/MW1-REPEAT-CORRECTION
// (and neighboring scenes ME2-THREE-PINS, MC5-NO-USE-FLAG, MC6-RECALL-FAIL-NOT-EMPTY)
// across seeds 1–5 × legacy/graph, and verifies worlds/expect/memory.json flips
// memory/MW1-REPEAT-CORRECTION to green.
import { afterEach, expect, setDefaultTimeout, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './contract-scenarios.js';

setDefaultTimeout(60_000); // 출처: graphs/policies/sim-at-land.yaml (5 seeds x 2 engines)

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

test('worlds/expect/memory.json promotes memory/MW1-REPEAT-CORRECTION to green', () => {
  const expectPath = resolve(import.meta.dir, '../../worlds/expect/memory.json');
  const table = JSON.parse(readFileSync(expectPath, 'utf8')) as {
    entries: Record<string, { expect: string; greenSince?: string; redReason?: string }>;
  };
  const row = table.entries['memory/MW1-REPEAT-CORRECTION'];
  expect(row?.expect).toBe('green');
  expect(row?.greenSince).toContain('MEMORY-WRITEBACK-WIRE');
  expect(row?.redReason).toBeUndefined();
});

test('MW1-REPEAT-CORRECTION and neighboring contract scenes · seeds 1–5 × legacy/graph all green', async () => {
  for (const id of ['MW1-REPEAT-CORRECTION', 'ME2-THREE-PINS', 'MC5-NO-USE-FLAG', 'MC6-RECALL-FAIL-NOT-EMPTY'] as const) {
    const scene = simWorldScenarios.find((s) => s.id === id);
    expect(scene).toBeDefined();
    const out: string[] = [];
    for (const engine of ['legacy', 'graph'] as const) {
      for (const seed of [1, 2, 3, 4, 5]) {
        const universeRoot = mkdtempSync(join(tmpdir(), `mw1-${id}-${engine}-${seed}-`));
        dirs.push(universeRoot);
        const ctx = {
          world: 'memory',
          scenarioId: id,
          engine,
          seed,
          universeRoot,
          recorder: { event: () => {} },
          random: seeded(seed * 2 + (engine === 'graph' ? 1 : 0)),
          device: () => { throw new Error('no device'); },
        } as unknown as SimWorldScenarioContext;
        const result = await scene!.run(ctx);
        out.push(
          `${engine}:${seed}:${result.ok ? 'ok' : `${(result as { reason?: string }).reason}`}`,
        );
      }
    }
    expect(out).toEqual(['legacy', 'graph'].flatMap((e) => [1, 2, 3, 4, 5].map((s) => `${e}:${s}:ok`)));
  }
});
