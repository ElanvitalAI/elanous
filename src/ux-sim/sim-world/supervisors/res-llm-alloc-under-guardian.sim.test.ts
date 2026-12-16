import { afterAll, afterEach, expect, setDefaultTimeout, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './res-llm-alloc-under-guardian.js';
import { pinFixedReviewColumn } from '../../../kit/review-mix/fixed-column.fixture.js';
// REVIEW-SUPPLY-ADAPTIVE: this scene tests the decision logic over the fixed 12-13 column (kit/review-mix/fixed-column.fixture).
const restoreFixedReviewColumn = pinFixedReviewColumn();
afterAll(restoreFixedReviewColumn);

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

test('RES-LLM-ALLOC-UNDER-GUARDIAN scenarios are registered in supervisors pack & expect', () => {
  expect(simWorldScenarios.map((s) => s.id)).toEqual([
    'RES-LLM-ALLOC-SHIFT',
    'RES-LLM-ALLOC-FAULTS',
  ]);
  const root = resolve(import.meta.dir, '../../../..');
  const yaml = readFileSync(join(root, 'src/ux-sim/worlds/packs/supervisors/res-llm-alloc-under-guardian.yaml'), 'utf8');
  const exp = JSON.parse(readFileSync(join(root, 'src/ux-sim/worlds/expect/supervisors/res-llm-alloc-under-guardian.json'), 'utf8')) as {
    entries: Record<string, { expect: string }>;
  };
  for (const id of ['RES-LLM-ALLOC-SHIFT', 'RES-LLM-ALLOC-FAULTS']) {
    expect(yaml).toContain(id);
    expect(exp.entries[`supervisors/${id}`]?.expect).toBe('green');
  }
});

for (const scene of simWorldScenarios) {
  test(`${scene.id} · seeds 1-5 x legacy/graph green`, async () => {
    const out: string[] = [];
    for (const engine of ['legacy', 'graph'] as const) {
      for (const seed of [1, 2, 3, 4, 5]) {
        const universeRoot = mkdtempSync(join(tmpdir(), `sim-llm-alloc-${scene.id}-`));
        dirs.push(universeRoot);
        const ctx = {
          world: 'supervisors',
          scenarioId: scene.id,
          seed,
          engine,
          universeRoot,
          recorder: { event: () => {} },
          random: seeded(seed * 2 + (engine === 'graph' ? 1 : 0)),
          device: () => { throw new Error('no device'); },
        } as unknown as SimWorldScenarioContext;
        const r = await scene.run(ctx);
        out.push(`${engine}:${seed}:${r.ok ? 'ok' : `${(r as { reason?: string }).reason} ${(r as { diff?: string }).diff}`}`);
      }
    }
    expect(out).toEqual(['legacy', 'graph'].flatMap((e) => [1, 2, 3, 4, 5].map((s) => `${e}:${s}:ok`)));
  });
}
