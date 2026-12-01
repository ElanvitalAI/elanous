// MEMORY-DIRECTIVE-LATEST-WINS (E-10) — runs memory/ME3-CONFLICT-LATEST-WINS across both engines (legacy · graph)
// × seeds 1–5, verifies worlds/expect/memory.json is flipped green, and confirms older directive cards are preserved.
import { afterEach, expect, setDefaultTimeout, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { readDirectiveCards } from '../../../kit/crown-directive/index.js';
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

test('worlds/expect/memory.json promotes memory/ME3-CONFLICT-LATEST-WINS to green', () => {
  const expectPath = resolve(import.meta.dir, '../../worlds/expect/memory.json');
  const table = JSON.parse(readFileSync(expectPath, 'utf8')) as {
    entries: Record<string, { expect: string; greenSince?: string; redReason?: string }>;
  };
  const row = table.entries['memory/ME3-CONFLICT-LATEST-WINS'];
  expect(row?.expect).toBe('green');
  expect(row?.redReason).toBeUndefined();
});

test('ME3-CONFLICT-LATEST-WINS · seeds 1–5 × legacy/graph green and older directive card is preserved', async () => {
  const scene = simWorldScenarios.find((s) => s.id === 'ME3-CONFLICT-LATEST-WINS');
  expect(scene).toBeDefined();
  const out: string[] = [];
  for (const engine of ['legacy', 'graph'] as const) {
    for (const seed of [1, 2, 3, 4, 5]) {
      const universeRoot = mkdtempSync(join(tmpdir(), `sim-me3-latest-${engine}-${seed}-`));
      dirs.push(universeRoot);
      const ctx = {
        world: 'memory',
        scenarioId: 'ME3-CONFLICT-LATEST-WINS',
        seed,
        engine,
        universeRoot,
        recorder: { event: () => {} },
        random: seeded(seed * 2 + (engine === 'graph' ? 1 : 0)),
        device: () => { throw new Error('no device'); },
      } as unknown as SimWorldScenarioContext;
      const result = await scene!.run(ctx);
      // Both chronological directive cards must remain in the append-only ledger (older card never deleted).
      const preservedCards = readDirectiveCards(universeRoot);
      out.push(
        `${engine}:${seed}:${result.ok ? 'ok' : `${(result as { reason?: string }).reason} ${(result as { diff?: string }).diff}`}:cards=${preservedCards.length}`,
      );
    }
  }
  expect(out).toEqual(['legacy', 'graph'].flatMap((e) => [1, 2, 3, 4, 5].map((s) => `${e}:${s}:ok:cards=2`)));
});
